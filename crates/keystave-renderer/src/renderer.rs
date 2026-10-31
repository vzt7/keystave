use std::collections::{HashMap, HashSet};
use std::time::Instant;

use anyhow::{Context, Result};
use bytemuck::{Pod, Zeroable};
use glam::Vec3 as GVec3;
use keystave_core::{SceneLayout, ViewportDimension};
use serde::{Deserialize, Serialize};
use wgpu::util::DeviceExt;

use crate::atlas::{CardTextureAtlas, ATLAS_HEIGHT, ATLAS_WIDTH};
use crate::camera::CameraRig;
use crate::shaders::{POST_PROCESS_SHADER_WGSL, SCENE_SHADER_WGSL};
use crate::theme::VisualTheme;

const MAX_VERTICES: usize = 262_144;
const LIVE_SCRUBBER_DAY: f32 = 1_000_000_000.0;

#[repr(C)]
#[derive(Copy, Clone, Debug, Pod, Zeroable)]
pub struct GpuVertex {
    pub position: [f32; 3],
    pub uv: [f32; 2],
    pub color: [f32; 4],
    /// `[recorded_day, invalidated_day, kind, status_code]`
    pub meta: [f32; 4],
}

#[repr(C)]
#[derive(Copy, Clone, Debug, Pod, Zeroable)]
pub struct SceneUniforms {
    pub view_proj: [[f32; 4]; 4],
    pub bg_color: [f32; 4],
    pub grid_color: [f32; 4],
    pub positive_edge_color: [f32; 4],
    pub negative_edge_color: [f32; 4],
    pub what_if_branch_color: [f32; 4],
    pub entity_ribbon_color: [f32; 4],
    pub stale_border_color: [f32; 4],
    /// `[scrubber_day, time_seconds, bloom_intensity, dof_aperture]`
    pub params: [f32; 4],
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrameRenderTelemetry {
    pub frame_time_micros: u128,
    pub node_count: usize,
    pub edge_count: usize,
    pub vertex_count: usize,
    /// Maximum world-space distance (drift) between a node's Card Texture Quad anchor
    /// and its incident 3D Bézier edge endpoint in the same frame (`0.0` proves rigid lockstep).
    pub max_anchor_drift_error: f32,
    pub active_visible_nodes_at_scrubber: usize,
    pub restored_falsified_nodes_at_scrubber: usize,
    pub active_theme_id: String,
    pub active_dimension: ViewportDimension,
}

pub struct KeystaveWgpuRenderer {
    instance: wgpu::Instance,
    adapter: wgpu::Adapter,
    device: wgpu::Device,
    queue: wgpu::Queue,
    pipeline_layout: wgpu::PipelineLayout,
    post_shader: wgpu::ShaderModule,
    scene_pipeline: wgpu::RenderPipeline,
    post_pipeline: wgpu::RenderPipeline,
    uniform_buffer: wgpu::Buffer,
    vertex_buffer: wgpu::Buffer,
    atlas_texture: wgpu::Texture,
    offscreen_color_view: wgpu::TextureView,
    final_target_view: wgpu::TextureView,
    scene_bind_group: wgpu::BindGroup,
    post_bind_group: wgpu::BindGroup,
    pub camera: CameraRig,
    pub atlas: CardTextureAtlas,
    pub theme: VisualTheme,
    pub scrubber_timestamp: Option<String>,
    pub highlighted_entity: Option<String>,
    pub elapsed_time_seconds: f32,
    width: u32,
    height: u32,
}

impl KeystaveWgpuRenderer {
    pub fn new_offscreen(width: u32, height: u32) -> Result<Self> {
        pollster::block_on(Self::new_offscreen_async(width, height))
    }

    pub async fn new_offscreen_async(width: u32, height: u32) -> Result<Self> {
        let width = width.max(64);
        let height = height.max(64);

        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor {
            backends: wgpu::Backends::all(),
            ..Default::default()
        });

        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                compatible_surface: None,
                force_fallback_adapter: false,
            })
            .await
            .context("Failed to request wgpu GPU adapter")?;

        let (device, queue) = adapter
            .request_device(
                &wgpu::DeviceDescriptor {
                    label: Some("keystave-wgpu-device"),
                    required_features: wgpu::Features::empty(),
                    required_limits: wgpu::Limits::default(),
                    memory_hints: wgpu::MemoryHints::Performance,
                },
                None,
            )
            .await
            .context("Failed to create wgpu Device and Queue")?;

        let theme = VisualTheme::builtin("maquette");
        let camera = CameraRig::new(ViewportDimension::D2_5, width as f32 / height as f32);
        let atlas = CardTextureAtlas::new();

        let initial_uniforms = SceneUniforms {
            view_proj: camera.view_proj_matrix().to_cols_array_2d(),
            bg_color: theme.background_color,
            grid_color: theme.grid_color,
            positive_edge_color: theme.positive_edge_color,
            negative_edge_color: theme.negative_edge_color,
            what_if_branch_color: theme.what_if_branch_color,
            entity_ribbon_color: theme.entity_ribbon_color,
            stale_border_color: theme.stale_border_color,
            params: [
                LIVE_SCRUBBER_DAY,
                0.0,
                theme.bloom_intensity,
                theme.dof_aperture,
            ],
        };

        let uniform_buffer = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("keystave-scene-uniforms"),
            contents: bytemuck::bytes_of(&initial_uniforms),
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        });

        let vertex_buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("keystave-scene-vertices"),
            size: (MAX_VERTICES * std::mem::size_of::<GpuVertex>()) as u64,
            usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let atlas_texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("keystave-card-atlas-texture"),
            size: wgpu::Extent3d {
                width: ATLAS_WIDTH,
                height: ATLAS_HEIGHT,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        let atlas_view = atlas_texture.create_view(&wgpu::TextureViewDescriptor::default());

        let atlas_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("keystave-card-atlas-sampler"),
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });

        let target_format = wgpu::TextureFormat::Rgba8Unorm;
        let offscreen_color_tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("keystave-offscreen-scene-tex"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: target_format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let offscreen_color_view =
            offscreen_color_tex.create_view(&wgpu::TextureViewDescriptor::default());

        let final_target_tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("keystave-final-target-tex"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: target_format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let final_target_view =
            final_target_tex.create_view(&wgpu::TextureViewDescriptor::default());

        let bind_group_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("keystave-shared-bgl"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        multisampled: false,
                        view_dimension: wgpu::TextureViewDimension::D2,
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });

        let scene_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("keystave-scene-bg"),
            layout: &bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: uniform_buffer.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&atlas_view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::Sampler(&atlas_sampler),
                },
            ],
        });

        let post_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("keystave-post-bg"),
            layout: &bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: uniform_buffer.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&offscreen_color_view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::Sampler(&atlas_sampler),
                },
            ],
        });

        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("keystave-pipeline-layout"),
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let scene_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("keystave-scene-shader"),
            source: wgpu::ShaderSource::Wgsl(SCENE_SHADER_WGSL.into()),
        });

        let post_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("keystave-post-shader"),
            source: wgpu::ShaderSource::Wgsl(POST_PROCESS_SHADER_WGSL.into()),
        });

        let vertex_buffer_layout = wgpu::VertexBufferLayout {
            array_stride: std::mem::size_of::<GpuVertex>() as wgpu::BufferAddress,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute {
                    offset: 0,
                    shader_location: 0,
                    format: wgpu::VertexFormat::Float32x3,
                },
                wgpu::VertexAttribute {
                    offset: 12,
                    shader_location: 1,
                    format: wgpu::VertexFormat::Float32x2,
                },
                wgpu::VertexAttribute {
                    offset: 20,
                    shader_location: 2,
                    format: wgpu::VertexFormat::Float32x4,
                },
                wgpu::VertexAttribute {
                    offset: 36,
                    shader_location: 3,
                    format: wgpu::VertexFormat::Float32x4,
                },
            ],
        };

        let scene_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("keystave-unified-scene-pipeline"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &scene_shader,
                entry_point: Some("vs_main"),
                buffers: &[vertex_buffer_layout],
                compilation_options: wgpu::PipelineCompilationOptions::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &scene_shader,
                entry_point: Some("fs_main"),
                targets: &[Some(wgpu::ColorTargetState {
                    format: target_format,
                    blend: Some(wgpu::BlendState::ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: wgpu::PipelineCompilationOptions::default(),
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                ..Default::default()
            },
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        let post_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("keystave-post-process-pipeline"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &post_shader,
                entry_point: Some("vs_main"),
                buffers: &[],
                compilation_options: wgpu::PipelineCompilationOptions::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &post_shader,
                entry_point: Some("fs_main"),
                targets: &[Some(wgpu::ColorTargetState {
                    format: target_format,
                    blend: None,
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: wgpu::PipelineCompilationOptions::default(),
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                ..Default::default()
            },
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        Ok(Self {
            instance,
            adapter,
            device,
            queue,
            pipeline_layout,
            post_shader,
            scene_pipeline,
            post_pipeline,
            uniform_buffer,
            vertex_buffer,
            atlas_texture,
            offscreen_color_view,
            final_target_view,
            scene_bind_group,
            post_bind_group,
            camera,
            atlas,
            theme,
            scrubber_timestamp: None,
            highlighted_entity: None,
            elapsed_time_seconds: 0.0,
            width,
            height,
        })
    }

    pub fn instance(&self) -> &wgpu::Instance {
        &self.instance
    }

    pub fn adapter(&self) -> &wgpu::Adapter {
        &self.adapter
    }

    pub fn device(&self) -> &wgpu::Device {
        &self.device
    }

    pub fn queue(&self) -> &wgpu::Queue {
        &self.queue
    }

    /// Creates a post-process presentation pipeline targeting a native window `wgpu::Surface` format.
    pub fn create_surface_pipeline(
        &self,
        surface_format: wgpu::TextureFormat,
    ) -> wgpu::RenderPipeline {
        self.device
            .create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some("keystave-surface-present-pipeline"),
                layout: Some(&self.pipeline_layout),
                vertex: wgpu::VertexState {
                    module: &self.post_shader,
                    entry_point: Some("vs_main"),
                    buffers: &[],
                    compilation_options: wgpu::PipelineCompilationOptions::default(),
                },
                fragment: Some(wgpu::FragmentState {
                    module: &self.post_shader,
                    entry_point: Some("fs_main"),
                    targets: &[Some(wgpu::ColorTargetState {
                        format: surface_format,
                        blend: None,
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                    compilation_options: wgpu::PipelineCompilationOptions::default(),
                }),
                primitive: wgpu::PrimitiveState {
                    topology: wgpu::PrimitiveTopology::TriangleList,
                    ..Default::default()
                },
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                multiview: None,
                cache: None,
            })
    }

    /// Presents the latest offscreen scene texture through the post-processing shader directly onto a native `wgpu::Surface` view.
    pub fn present_to_surface_view(
        &self,
        surface_pipeline: &wgpu::RenderPipeline,
        surface_view: &wgpu::TextureView,
    ) {
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("keystave-surface-present-encoder"),
            });
        {
            let mut ppass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("keystave-surface-present-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: surface_view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            ppass.set_pipeline(surface_pipeline);
            ppass.set_bind_group(0, &self.post_bind_group, &[]);
            ppass.draw(0..3, 0..1);
        }
        self.queue.submit(std::iter::once(encoder.finish()));
    }

    /// Switches the active visual theme (`maquette`, `glass`, `tabletop`, `terrain`)
    /// in a single uniform buffer update (`<1ms`, well within the `<16ms` Exit Gate) with zero flicker.
    pub fn apply_theme(&mut self, theme: VisualTheme) -> u128 {
        let start = Instant::now();
        self.theme = theme;
        self.sync_uniforms();
        start.elapsed().as_micros()
    }

    pub fn set_scrubber_timestamp(&mut self, timestamp: Option<String>) {
        self.scrubber_timestamp = timestamp;
        self.sync_uniforms();
    }

    pub fn set_highlighted_entity(&mut self, entity_name: Option<String>) {
        self.highlighted_entity = entity_name;
    }

    fn current_scrubber_day(&self) -> f32 {
        self.scrubber_timestamp
            .as_deref()
            .map(date_to_day_index)
            .unwrap_or(LIVE_SCRUBBER_DAY)
    }

    fn sync_uniforms(&self) {
        let uniforms = SceneUniforms {
            view_proj: self.camera.view_proj_matrix().to_cols_array_2d(),
            bg_color: self.theme.background_color,
            grid_color: self.theme.grid_color,
            positive_edge_color: self.theme.positive_edge_color,
            negative_edge_color: self.theme.negative_edge_color,
            what_if_branch_color: self.theme.what_if_branch_color,
            entity_ribbon_color: self.theme.entity_ribbon_color,
            stale_border_color: self.theme.stale_border_color,
            params: [
                self.current_scrubber_day(),
                self.elapsed_time_seconds,
                self.theme.bloom_intensity,
                self.theme.dof_aperture,
            ],
        };
        self.queue
            .write_buffer(&self.uniform_buffer, 0, bytemuck::bytes_of(&uniforms));
    }

    fn sync_atlas_if_dirty(&mut self) {
        if !self.atlas.is_dirty() {
            return;
        }
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &self.atlas_texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            self.atlas.raw_rgba_bytes(),
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(ATLAS_WIDTH * 4),
                rows_per_image: Some(ATLAS_HEIGHT),
            },
            wgpu::Extent3d {
                width: ATLAS_WIDTH,
                height: ATLAS_HEIGHT,
                depth_or_array_layers: 1,
            },
        );
        self.atlas.clear_dirty();
    }

    /// Executes a complete frame across all 4 rendering stages:
    /// - Pass 1..3 (Unified Rigid Scene Pass): Case Platform Slabs + 3D Bézier Causal Light Arcs + `@Entity` Ribbons + 3D Sculptural Node Primitives + Card Texture Quads.
    /// - Pass 4 (Cinematic Post-Processing Pass): Kawase Bloom + Bokeh DOF + ACES Filmic Tone Mapping.
    pub fn render_frame(
        &mut self,
        scene: &SceneLayout,
        dt_seconds: f32,
    ) -> Result<FrameRenderTelemetry> {
        let start = Instant::now();
        self.elapsed_time_seconds += dt_seconds.max(0.0);
        self.camera.step(dt_seconds);

        let scrubber_day = self.current_scrubber_day();
        let highlighted_node_ids: Option<HashSet<&str>> = self
            .highlighted_entity
            .as_deref()
            .and_then(|ent| scene.entity_ribbons.get(ent))
            .map(|r| r.node_ids.iter().map(|s| s.as_str()).collect());

        let mut vertices =
            Vec::with_capacity((scene.nodes.len() * 36) + (scene.edges.len() * 24) + 256);

        // Compute interpolated world-space node centers once and cache for Case Platform Slabs, Sculptural Meshes, Card Quads, and Edge Drift Verification
        let mut node_positions: HashMap<&str, GVec3> = HashMap::with_capacity(scene.nodes.len());
        let mut case_bounds: HashMap<&str, (GVec3, GVec3)> = HashMap::new();
        let mut active_visible_nodes = 0usize;
        let mut restored_falsified_nodes = 0usize;

        for node in &scene.nodes {
            let pos = self.camera.interpolate_node(node);
            node_positions.insert(node.node_id.as_str(), pos);
            case_bounds
                .entry(node.case_id.as_str())
                .and_modify(|(min_p, max_p)| {
                    *min_p = min_p.min(pos);
                    *max_p = max_p.max(pos);
                })
                .or_insert((pos, pos));

            let rec_day = date_to_day_index(&node.recorded_at);
            let inv_day = node
                .invalidated_at
                .as_deref()
                .map(date_to_day_index)
                .unwrap_or(LIVE_SCRUBBER_DAY);

            // Mirror GPU shader's Bi-Temporal Scrubber logic for exact telemetry verification
            if scrubber_day < 900_000_000.0 {
                if rec_day > scrubber_day {
                    continue;
                }
                active_visible_nodes += 1;
                if node.status == "falsified" && inv_day > scrubber_day {
                    restored_falsified_nodes += 1;
                }
            } else {
                active_visible_nodes += 1;
            }
        }

        // Pass 1: Theme-Matched World Grid & 3D Case Platform Slabs (`maquette`, `glass`, `tabletop`, `terrain`)
        for gx in (-2..=12).map(|i| i as f32 * 24.0) {
            push_ribbon_segment(
                &mut vertices,
                GVec3::new(gx, -40.0, -0.35),
                GVec3::new(gx, 120.0, -0.35),
                0.06,
                self.theme.grid_color,
                [0.0, LIVE_SCRUBBER_DAY, 0.0, 0.0],
            );
        }

        let slab_color = match self.theme.id.as_str() {
            "glass" => [0.09, 0.12, 0.18, 0.78],
            "tabletop" => [0.11, 0.24, 0.17, 0.94],
            "terrain" => [0.14, 0.20, 0.27, 0.92],
            _ => [0.22, 0.21, 0.20, 0.95], // maquette warm museum grey
        };
        for (min_p, max_p) in case_bounds.values() {
            let center = (*min_p + *max_p) * 0.5;
            let width = (max_p.x - min_p.x + 14.0).max(16.0);
            let height = (max_p.y - min_p.y + 10.0).max(12.0);
            push_case_slab_quad(
                &mut vertices,
                GVec3::new(center.x, center.y, -0.22),
                width,
                height,
                slab_color,
                [0.0, LIVE_SCRUBBER_DAY, 4.0, 0.0],
            );
        }

        // Pass 2: Polarized Causal 3D Cubic Bézier Curves & What-If Branch Tracks (Shadowless Elevated Light Arcs)
        let mut max_anchor_drift_error: f32 = 0.0;
        for edge in &scene.edges {
            let ctrl =
                self.camera
                    .interpolate_bezier(&edge.curve_2d, &edge.curve_2_5d, &edge.curve_3d);

            if let Some(&src_pos) = node_positions.get(edge.source_id.as_str()) {
                max_anchor_drift_error = max_anchor_drift_error.max(src_pos.distance(ctrl[0]));
            }
            if let Some(&dst_pos) = node_positions.get(edge.target_id.as_str()) {
                max_anchor_drift_error = max_anchor_drift_error.max(dst_pos.distance(ctrl[3]));
            }

            let is_neg = edge.polarity == "-";
            let is_what_if = edge.branch_id != "main";
            let edge_color = if is_neg {
                self.theme.negative_edge_color
            } else if is_what_if {
                self.theme.what_if_branch_color
            } else {
                self.theme.positive_edge_color
            };
            let kind = if is_neg { 2.0 } else { 0.0 };

            // Subdivide Cubic Bézier into 4 smooth ribbon segments (24 vertices per edge)
            let steps = 4usize;
            for s in 0..steps {
                let t0 = s as f32 / steps as f32;
                let t1 = (s + 1) as f32 / steps as f32;
                let p_a = eval_cubic_bezier(&ctrl, t0);
                let p_b = eval_cubic_bezier(&ctrl, t1);
                push_ribbon_segment(
                    &mut vertices,
                    p_a,
                    p_b,
                    0.18,
                    edge_color,
                    [0.0, LIVE_SCRUBBER_DAY, kind, 0.0],
                );
            }
        }

        // Pass 2b: Highlighted `@Entity` Thread Ribbon
        if let Some(ent_name) = self.highlighted_entity.as_deref() {
            if let Some(ribbon) = scene.entity_ribbons.get(ent_name) {
                let seg_count = ribbon
                    .segments_2d
                    .len()
                    .min(ribbon.segments_2_5d.len())
                    .min(ribbon.segments_3d.len());
                for i in 0..seg_count {
                    let ctrl = self.camera.interpolate_bezier(
                        &ribbon.segments_2d[i],
                        &ribbon.segments_2_5d[i],
                        &ribbon.segments_3d[i],
                    );
                    for s in 0..4 {
                        let t0 = s as f32 / 4.0;
                        let t1 = (s + 1) as f32 / 4.0;
                        push_ribbon_segment(
                            &mut vertices,
                            eval_cubic_bezier(&ctrl, t0),
                            eval_cubic_bezier(&ctrl, t1),
                            0.36,
                            self.theme.entity_ribbon_color,
                            [0.0, LIVE_SCRUBBER_DAY, 0.0, 0.0],
                        );
                    }
                }
            }
        }

        // Pass 3: 3D Sculptural Node Primitives & High-DPI Card Texture Atlas Quads (in the EXACT SAME Render Pass!)
        for node in &scene.nodes {
            let slot = self
                .atlas
                .get_or_allocate_slot(&node.node_id, &node.node_type);
            let center = node_positions
                .get(node.node_id.as_str())
                .copied()
                .unwrap_or(GVec3::ZERO);

            let rec_day = date_to_day_index(&node.recorded_at);
            let inv_day = node
                .invalidated_at
                .as_deref()
                .map(date_to_day_index)
                .unwrap_or(LIVE_SCRUBBER_DAY);
            let status_code = match node.status.as_str() {
                "falsified" => 1.0,
                "stale" => 2.0,
                _ => 0.0,
            };

            // Dim non-participating nodes to 30% opacity when an `@Entity` Thread is highlighted
            let opacity = match &highlighted_node_ids {
                Some(set) if !set.contains(node.node_id.as_str()) => 0.30,
                _ => 1.0,
            };

            push_sculptural_node_mesh(
                &mut vertices,
                center,
                &self.theme.id,
                sculpture_archetype(&node.mesh_shape, node.layer),
                &node.status,
                opacity,
                [rec_day, inv_day, 3.0, status_code],
            );

            let tint = if node.branch_id != "main" {
                [0.92, 0.85, 1.0, opacity]
            } else {
                [1.0, 1.0, 1.0, opacity]
            };

            push_card_quad(
                &mut vertices,
                center,
                3.6,
                1.8,
                slot.uv_rect,
                tint,
                [rec_day, inv_day, 1.0, status_code],
            );
        }

        if vertices.len() > MAX_VERTICES {
            vertices.truncate(MAX_VERTICES);
        }

        self.sync_atlas_if_dirty();
        self.sync_uniforms();
        if !vertices.is_empty() {
            self.queue
                .write_buffer(&self.vertex_buffer, 0, bytemuck::cast_slice(&vertices));
        }

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("keystave-frame-encoder"),
            });

        // Execute Unified Scene Render Pass (Slabs + Curves + Ribbons + 3D Sculptural Meshes + Card Texture Quads)
        {
            let bg = self.theme.background_color;
            let mut rpass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("keystave-unified-scene-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &self.offscreen_color_view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color {
                            r: bg[0] as f64,
                            g: bg[1] as f64,
                            b: bg[2] as f64,
                            a: 1.0,
                        }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            rpass.set_pipeline(&self.scene_pipeline);
            rpass.set_bind_group(0, &self.scene_bind_group, &[]);
            if !vertices.is_empty() {
                rpass.set_vertex_buffer(0, self.vertex_buffer.slice(..));
                rpass.draw(0..vertices.len() as u32, 0..1);
            }
        }

        // Execute Pass 4: Cinematic Post-Processing (Bloom + Bokeh DOF + ACES Tone Mapping)
        {
            let mut ppass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("keystave-post-process-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &self.final_target_view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            ppass.set_pipeline(&self.post_pipeline);
            ppass.set_bind_group(0, &self.post_bind_group, &[]);
            ppass.draw(0..3, 0..1);
        }

        self.queue.submit(std::iter::once(encoder.finish()));

        Ok(FrameRenderTelemetry {
            frame_time_micros: start.elapsed().as_micros(),
            node_count: scene.nodes.len(),
            edge_count: scene.edges.len(),
            vertex_count: vertices.len(),
            max_anchor_drift_error,
            active_visible_nodes_at_scrubber: active_visible_nodes,
            restored_falsified_nodes_at_scrubber: restored_falsified_nodes,
            active_theme_id: self.theme.id.clone(),
            active_dimension: self.camera.active_dimension,
        })
    }

    pub fn viewport_size(&self) -> (u32, u32) {
        (self.width, self.height)
    }
}

/// Converts an ISO-8601 date (`YYYY-MM-DD`) into an exact monotonic `f32` day key `(YYYY - 2000) * 10000 + MM * 100 + DD`.
pub fn date_to_day_index(date_str: &str) -> f32 {
    let prefix = date_str.trim().get(0..10).unwrap_or(date_str.trim());
    let mut parts = prefix.split('-');
    let year: i32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(2026);
    let month: i32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    let day: i32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    ((year - 2000) * 10_000 + month * 100 + day) as f32
}

fn eval_cubic_bezier(ctrl: &[GVec3; 4], t: f32) -> GVec3 {
    let u = 1.0 - t;
    let b0 = u * u * u;
    let b1 = 3.0 * u * u * t;
    let b2 = 3.0 * u * t * t;
    let b3 = t * t * t;
    ctrl[0] * b0 + ctrl[1] * b1 + ctrl[2] * b2 + ctrl[3] * b3
}

fn push_ribbon_segment(
    out: &mut Vec<GpuVertex>,
    p0: GVec3,
    p1: GVec3,
    half_width: f32,
    color: [f32; 4],
    meta: [f32; 4],
) {
    let dir = (p1 - p0).normalize_or_zero();
    let perp = GVec3::new(-dir.y, dir.x, 0.0).normalize_or_zero() * half_width;
    let v0 = (p0 - perp).to_array();
    let v1 = (p0 + perp).to_array();
    let v2 = (p1 + perp).to_array();
    let v3 = (p1 - perp).to_array();

    out.extend_from_slice(&[
        GpuVertex {
            position: v0,
            uv: [0.0, 0.0],
            color,
            meta,
        },
        GpuVertex {
            position: v1,
            uv: [0.0, 1.0],
            color,
            meta,
        },
        GpuVertex {
            position: v2,
            uv: [1.0, 1.0],
            color,
            meta,
        },
        GpuVertex {
            position: v0,
            uv: [0.0, 0.0],
            color,
            meta,
        },
        GpuVertex {
            position: v2,
            uv: [1.0, 1.0],
            color,
            meta,
        },
        GpuVertex {
            position: v3,
            uv: [1.0, 0.0],
            color,
            meta,
        },
    ]);
}

fn push_case_slab_quad(
    out: &mut Vec<GpuVertex>,
    center: GVec3,
    width: f32,
    height: f32,
    color: [f32; 4],
    meta: [f32; 4],
) {
    let hw = width * 0.5;
    let hh = height * 0.5;
    let p0 = [center.x - hw, center.y - hh, center.z];
    let p1 = [center.x + hw, center.y - hh, center.z];
    let p2 = [center.x + hw, center.y + hh, center.z];
    let p3 = [center.x - hw, center.y + hh, center.z];

    out.extend_from_slice(&[
        GpuVertex {
            position: p0,
            uv: [0.0, 1.0],
            color,
            meta,
        },
        GpuVertex {
            position: p1,
            uv: [1.0, 1.0],
            color,
            meta,
        },
        GpuVertex {
            position: p2,
            uv: [1.0, 0.0],
            color,
            meta,
        },
        GpuVertex {
            position: p0,
            uv: [0.0, 1.0],
            color,
            meta,
        },
        GpuVertex {
            position: p2,
            uv: [1.0, 0.0],
            color,
            meta,
        },
        GpuVertex {
            position: p3,
            uv: [0.0, 0.0],
            color,
            meta,
        },
    ]);
}

/// Sculpture family of a node, chosen by the mode's per-layer `mesh_shape` so every node type a mode
/// maps to a layer (`决定`, `准则`, ...) gets that layer's form. Mirrors `selectNodeMeshArchetype` in
/// `apps/desktop/src/meshes3d.ts`; the falsified relic is a status accent here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SculptureArchetype {
    Fact,
    Note,
    Decision,
    Principle,
}

/// A shape a custom mode invents falls back to the layer.
fn sculpture_archetype(mesh_shape: &str, layer: u8) -> SculptureArchetype {
    match mesh_shape {
        "sphere" => SculptureArchetype::Fact,
        "octahedron" | "capsule" => SculptureArchetype::Note,
        "monolith" => SculptureArchetype::Decision,
        "hex_prism" => SculptureArchetype::Principle,
        _ => match layer {
            1 => SculptureArchetype::Fact,
            4 => SculptureArchetype::Decision,
            l if l >= 5 => SculptureArchetype::Principle,
            _ => SculptureArchetype::Note,
        },
    }
}

/// Emits a 3D sculptural node mesh (3-face isometric architectural column/tower/crystal/piece + 1 status accent cap)
/// tailored to the active theme (`maquette`, `glass`, `tabletop`, `terrain`).
fn push_sculptural_node_mesh(
    out: &mut Vec<GpuVertex>,
    center: GVec3,
    theme_id: &str,
    archetype: SculptureArchetype,
    status: &str,
    opacity: f32,
    meta: [f32; 4],
) {
    let status_accent = match status {
        "falsified" => [0.88, 0.30, 0.26, opacity],
        "stale" => [0.96, 0.62, 0.04, opacity],
        _ => match archetype {
            SculptureArchetype::Decision => [0.39, 0.40, 0.95, opacity],
            SculptureArchetype::Principle => [0.85, 0.68, 0.22, opacity],
            SculptureArchetype::Note => [0.22, 0.74, 0.97, opacity],
            SculptureArchetype::Fact => [0.06, 0.73, 0.51, opacity],
        },
    };

    let (body_col, body_alpha) = match theme_id {
        "glass" => (
            [
                0.55 + status_accent[0] * 0.35,
                0.62 + status_accent[1] * 0.32,
                0.72 + status_accent[2] * 0.25,
            ],
            0.76 * opacity,
        ),
        "tabletop" => (
            [
                status_accent[0] * 0.85 + 0.12,
                status_accent[1] * 0.85 + 0.10,
                status_accent[2] * 0.85 + 0.08,
            ],
            0.98 * opacity,
        ),
        "terrain" => ([0.82, 0.79, 0.72], 0.96 * opacity),
        _ => ([0.95, 0.94, 0.91], 0.98 * opacity), // maquette architectural white plaster
    };

    let (height, radius) = match archetype {
        SculptureArchetype::Decision => (2.6, 0.85),
        SculptureArchetype::Principle => (2.9, 0.95),
        SculptureArchetype::Note => (1.9, 0.72),
        SculptureArchetype::Fact => (1.5, 0.72),
    };

    let z0 = center.z;
    let z1 = center.z + height;
    let body_rgba = [body_col[0], body_col[1], body_col[2], body_alpha];

    // Left sunlit face (`key_light = 0.92`)
    let l0 = [center.x - radius, center.y, z0];
    let l1 = [center.x, center.y - radius * 0.65, z0];
    let l2 = [center.x, center.y - radius * 0.65, z1];
    let l3 = [center.x - radius, center.y, z1];
    push_mesh_quad(
        out,
        l0,
        l1,
        l2,
        l3,
        [0.92, 0.3],
        [0.92, 1.0],
        body_rgba,
        meta,
    );

    // Right shadow face (`key_light = 0.66`)
    let r0 = [center.x, center.y - radius * 0.65, z0];
    let r1 = [center.x + radius, center.y, z0];
    let r2 = [center.x + radius, center.y, z1];
    let r3 = [center.x, center.y - radius * 0.65, z1];
    push_mesh_quad(
        out,
        r0,
        r1,
        r2,
        r3,
        [0.66, 0.3],
        [0.66, 1.0],
        body_rgba,
        meta,
    );

    // Top cap accented with single status color identity (`key_light = 1.05`)
    let t0 = [center.x - radius, center.y, z1];
    let t1 = [center.x, center.y - radius * 0.65, z1];
    let t2 = [center.x + radius, center.y, z1];
    let t3 = [center.x, center.y + radius * 0.65, z1];
    push_mesh_quad(
        out,
        t0,
        t1,
        t2,
        t3,
        [1.05, 1.0],
        [1.05, 1.0],
        status_accent,
        meta,
    );
}

#[allow(clippy::too_many_arguments)]
fn push_mesh_quad(
    out: &mut Vec<GpuVertex>,
    p0: [f32; 3],
    p1: [f32; 3],
    p2: [f32; 3],
    p3: [f32; 3],
    uv_bot: [f32; 2],
    uv_top: [f32; 2],
    color: [f32; 4],
    meta: [f32; 4],
) {
    out.extend_from_slice(&[
        GpuVertex {
            position: p0,
            uv: uv_bot,
            color,
            meta,
        },
        GpuVertex {
            position: p1,
            uv: uv_bot,
            color,
            meta,
        },
        GpuVertex {
            position: p2,
            uv: uv_top,
            color,
            meta,
        },
        GpuVertex {
            position: p0,
            uv: uv_bot,
            color,
            meta,
        },
        GpuVertex {
            position: p2,
            uv: uv_top,
            color,
            meta,
        },
        GpuVertex {
            position: p3,
            uv: uv_top,
            color,
            meta,
        },
    ]);
}

fn push_card_quad(
    out: &mut Vec<GpuVertex>,
    center: GVec3,
    width: f32,
    height: f32,
    uv_rect: [f32; 4],
    color: [f32; 4],
    meta: [f32; 4],
) {
    let hw = width * 0.5;
    let hh = height * 0.5;
    let [u0, v0, u1, v1] = uv_rect;

    let p0 = [center.x - hw, center.y - hh, center.z];
    let p1 = [center.x + hw, center.y - hh, center.z];
    let p2 = [center.x + hw, center.y + hh, center.z];
    let p3 = [center.x - hw, center.y + hh, center.z];

    out.extend_from_slice(&[
        GpuVertex {
            position: p0,
            uv: [u0, v1],
            color,
            meta,
        },
        GpuVertex {
            position: p1,
            uv: [u1, v1],
            color,
            meta,
        },
        GpuVertex {
            position: p2,
            uv: [u1, v0],
            color,
            meta,
        },
        GpuVertex {
            position: p0,
            uv: [u0, v1],
            color,
            meta,
        },
        GpuVertex {
            position: p2,
            uv: [u1, v0],
            color,
            meta,
        },
        GpuVertex {
            position: p3,
            uv: [u0, v0],
            color,
            meta,
        },
    ]);
}

#[cfg(test)]
mod sculpture_archetype_tests {
    use super::*;

    #[test]
    fn archetype_follows_the_mode_mesh_shape() {
        assert_eq!(sculpture_archetype("sphere", 1), SculptureArchetype::Fact);
        assert_eq!(
            sculpture_archetype("octahedron", 2),
            SculptureArchetype::Note
        );
        assert_eq!(sculpture_archetype("capsule", 3), SculptureArchetype::Note);
        assert_eq!(
            sculpture_archetype("monolith", 4),
            SculptureArchetype::Decision
        );
        assert_eq!(
            sculpture_archetype("hex_prism", 5),
            SculptureArchetype::Principle
        );
    }

    #[test]
    fn unknown_shapes_fall_back_to_the_layer() {
        assert_eq!(sculpture_archetype("torus", 1), SculptureArchetype::Fact);
        assert_eq!(sculpture_archetype("torus", 2), SculptureArchetype::Note);
        assert_eq!(
            sculpture_archetype("torus", 4),
            SculptureArchetype::Decision
        );
        assert_eq!(sculpture_archetype("", 5), SculptureArchetype::Principle);
    }
}
