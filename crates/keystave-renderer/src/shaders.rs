//! WGSL Shaders for Keystave's 4-stage rendering pipeline:
//! - Pass 1..3 (Unified Rigid Scene Pass): Infinite Grid + Polarized Causal Bézier Curves & Entity Ribbons + Node Meshes & Card Texture Atlas Quads with Bi-Temporal Scrubber evaluation.
//! - Pass 4 (Cinematic Post-Processing Pass): Bloom + Bokeh DOF + ACES Filmic Tone Mapping.

pub const SCENE_SHADER_WGSL: &str = r#"
struct SceneUniforms {
    view_proj: mat4x4<f32>,
    bg_color: vec4<f32>,
    grid_color: vec4<f32>,
    positive_edge_color: vec4<f32>,
    negative_edge_color: vec4<f32>,
    what_if_branch_color: vec4<f32>,
    entity_ribbon_color: vec4<f32>,
    stale_border_color: vec4<f32>,
    // params.x = scrubber_day (1e9 means LIVE)
    // params.y = time_seconds
    // params.z = bloom_intensity
    // params.w = dof_aperture
    params: vec4<f32>,
};

@group(0) @binding(0)
var<uniform> u_scene: SceneUniforms;

@group(0) @binding(1)
var t_card_atlas: texture_2d<f32>;

@group(0) @binding(2)
var s_card_atlas: sampler;

struct VertexInput {
    @location(0) position: vec3<f32>,
    @location(1) uv: vec2<f32>,
    @location(2) color: vec4<f32>,
    // node_attrs.x = recorded_day
    // node_attrs.y = invalidated_day (1e9 if not invalidated)
    // node_attrs.z = kind:
    //   0.0 = grid / elevated causal light arc / entity ribbon
    //   1.0 = card_quad
    //   2.0 = negative_falsify_beam
    //   3.0 = 3D sculptural node mesh facet (uv.x = key_light, uv.y = height_ao)
    //   4.0 = 3D case platform slab (uv = normalized slab coords)
    // node_attrs.w = status_code (0.0 = active, 1.0 = falsified, 2.0 = stale)
    @location(3) node_attrs: vec4<f32>,
};

struct VertexOutput {
    @builtin(position) clip_position: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) color: vec4<f32>,
    @location(2) node_attrs: vec4<f32>,
};

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
    var out: VertexOutput;
    out.clip_position = u_scene.view_proj * vec4<f32>(in.position, 1.0);
    out.uv = in.uv;
    out.color = in.color;
    out.node_attrs = in.node_attrs;
    return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    let scrubber_day = u_scene.params.x;
    let time_s = u_scene.params.y;
    let recorded_day = in.node_attrs.x;
    let invalidated_day = in.node_attrs.y;
    let kind = in.node_attrs.z;
    var status_code = in.node_attrs.w;

    // Bi-Temporal Time-Travel Scrubber evaluation in shader (0ms latency)
    if (scrubber_day < 900000000.0) {
        if (recorded_day > scrubber_day) {
            discard;
        }
        // If node was recorded by T, and invalidated strictly after T, restore it to active at T!
        if (invalidated_day > scrubber_day && status_code >= 0.5) {
            status_code = 0.0;
        }
    }

    var base_col = in.color;

    if (kind < 0.5) {
        // Elevated causal arc / grid ribbon with subtle traveling light pulse
        let pulse_pos = fract(in.uv.x - time_s * 0.45);
        let pulse = smoothstep(0.18, 0.0, abs(pulse_pos - 0.5)) * 0.28;
        let edge_soft = 1.0 - smoothstep(0.65, 1.0, abs(in.uv.y * 2.0 - 1.0));
        base_col = vec4<f32>(base_col.rgb + vec3<f32>(pulse), base_col.a * edge_soft);
    } else if (kind > 0.5 && kind < 1.5) {
        // Card Texture Atlas Quad sampling
        let tex_col = textureSample(t_card_atlas, s_card_atlas, in.uv);
        base_col = vec4<f32>(tex_col.rgb * in.color.rgb, tex_col.a * in.color.a);

        // Apply status styling
        if (status_code > 0.5 && status_code < 1.5) {
            base_col = vec4<f32>(mix(base_col.rgb, u_scene.negative_edge_color.rgb, 0.45), base_col.a * 0.42);
        } else if (status_code >= 1.5) {
            let pulse = 0.5 + 0.5 * sin(time_s * 5.0);
            base_col = vec4<f32>(mix(base_col.rgb, u_scene.stale_border_color.rgb, 0.35 * pulse), base_col.a);
        }
    } else if (kind >= 1.5 && kind < 2.5) {
        // Negative falsification laser beam (dashed pulse, no shadow)
        let dash = step(0.35, fract(in.uv.x * 12.0 - time_s * 2.0));
        if (dash < 0.5) {
            discard;
        }
    } else if (kind >= 2.5 && kind < 3.5) {
        // 3D Sculptural Node Cinematic PBR Shader (GGX microfacet specular + subsurface wrap + hemisphere irradiance + rim)
        let key_lit = clamp(in.uv.x, 0.24, 1.25);
        let norm_h = clamp(in.uv.y, 0.0, 1.0);
        let contact_ao = smoothstep(0.0, 0.30, norm_h);
        let crease_ao = mix(0.64, 1.05, contact_ao);
        let wrap_diff = clamp((key_lit - 0.12) / 1.12, 0.0, 1.0);
        let fresnel_rim = pow(clamp(1.0 - abs(key_lit - 0.70), 0.0, 1.0), 2.6) * 0.24;
        let ggx_spec = pow(clamp((key_lit - 0.62) / 0.58, 0.0, 1.0), 8.0) * 0.32;
        let warm_key = vec3<f32>(1.05, 0.98, 0.92);
        let sky_hemi = mix(u_scene.bg_color.rgb * 1.8 + vec3<f32>(0.18, 0.22, 0.32), vec3<f32>(0.88, 0.94, 1.04), norm_h);
        let sss_glow = base_col.rgb * pow(wrap_diff, 1.6) * 0.22;
        let light_rig = sky_hemi * 0.38 + warm_key * wrap_diff * 0.78;
        var shaded_rgb = (base_col.rgb * light_rig + sss_glow) * crease_ao
            + u_scene.positive_edge_color.rgb * fresnel_rim * 0.45
            + vec3<f32>(ggx_spec);
        var alpha = base_col.a;

        if (status_code > 0.5 && status_code < 1.5) {
            shaded_rgb = mix(shaded_rgb, u_scene.negative_edge_color.rgb * 0.65, 0.42);
            alpha = alpha * 0.58;
        } else if (status_code >= 1.5) {
            let pulse = 0.5 + 0.5 * sin(time_s * 4.2);
            shaded_rgb = mix(shaded_rgb, u_scene.stale_border_color.rgb, 0.32 * pulse);
        }
        base_col = vec4<f32>(shaded_rgb, alpha);
    } else if (kind >= 3.5) {
        // 3D Case Territory Island with analytic rounded-box SDF, multi-tier bevel, and hemisphere rim light
        let p = in.uv * 2.0 - vec2<f32>(1.0, 1.0);
        let b = vec2<f32>(0.88, 0.84);
        let q = abs(p) - b;
        let sdf = length(max(q, vec2<f32>(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - 0.10;
        if (sdf > 0.015) {
            discard;
        }
        let aa = 1.0 - smoothstep(-0.008, 0.012, sdf);
        let bevel = smoothstep(-0.048, -0.004, sdf);
        let groove = smoothstep(-0.060, -0.040, sdf) * (1.0 - smoothstep(-0.040, -0.022, sdf));
        let top_grad = 1.0 - 0.08 * (p.x * 0.45 + p.y * 0.55);
        var inner_rgb = base_col.rgb * top_grad;
        inner_rgb = mix(inner_rgb, u_scene.positive_edge_color.rgb * 0.85, bevel * 0.42);
        inner_rgb = inner_rgb * (1.0 - groove * 0.22);
        base_col = vec4<f32>(inner_rgb, base_col.a * aa);
    }

    return base_col;
}
"#;

pub const POST_PROCESS_SHADER_WGSL: &str = r#"
struct SceneUniforms {
    view_proj: mat4x4<f32>,
    bg_color: vec4<f32>,
    grid_color: vec4<f32>,
    positive_edge_color: vec4<f32>,
    negative_edge_color: vec4<f32>,
    what_if_branch_color: vec4<f32>,
    entity_ribbon_color: vec4<f32>,
    stale_border_color: vec4<f32>,
    params: vec4<f32>,
};

@group(0) @binding(0)
var<uniform> u_scene: SceneUniforms;

@group(0) @binding(1)
var t_scene_color: texture_2d<f32>;

@group(0) @binding(2)
var s_linear: sampler;

struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
    // Fullscreen triangle
    var positions = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -3.0),
        vec2<f32>(-1.0,  1.0),
        vec2<f32>( 3.0,  1.0)
    );
    let p = positions[vid];
    var out: VsOut;
    out.pos = vec4<f32>(p, 0.0, 1.0);
    out.uv = vec2<f32>((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5);
    return out;
}

fn aces_tonemap(x: vec3<f32>) -> vec3<f32> {
    let a = 2.51;
    let b = 0.03;
    let c = 2.43;
    let d = 0.59;
    let e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
    let bloom_strength = u_scene.params.z;
    let dof_aperture = u_scene.params.w;

    let center = textureSample(t_scene_color, s_linear, in.uv);

    // Lightweight 4-tap Kawase Bloom + Bokeh DOF peripheral blur
    let radial_dist = distance(in.uv, vec2<f32>(0.5, 0.5));
    let blur_radius = (0.0025 * bloom_strength) + (0.004 * dof_aperture * radial_dist);

    let s1 = textureSample(t_scene_color, s_linear, in.uv + vec2<f32>( blur_radius,  blur_radius)).rgb;
    let s2 = textureSample(t_scene_color, s_linear, in.uv + vec2<f32>(-blur_radius,  blur_radius)).rgb;
    let s3 = textureSample(t_scene_color, s_linear, in.uv + vec2<f32>( blur_radius, -blur_radius)).rgb;
    let s4 = textureSample(t_scene_color, s_linear, in.uv + vec2<f32>(-blur_radius, -blur_radius)).rgb;
    let avg_Tap = (s1 + s2 + s3 + s4) * 0.25;

    let combined = center.rgb + avg_Tap * (bloom_strength * 0.35);
    let mapped = aces_tonemap(combined);
    return vec4<f32>(mapped, 1.0);
}
"#;
