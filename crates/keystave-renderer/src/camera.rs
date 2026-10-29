use glam::{Mat4, Vec3 as GVec3};
use keystave_core::{CubicBezier3D, NodeSpatialLayout, Vec3 as CoreVec3, ViewportDimension};
use serde::{Deserialize, Serialize};

/// Camera state machine supporting `<300ms` spring morphing between
/// 2D Blueprint (Orthographic), 2.5D Tactical Sandbox (45° Isometric), and 3D Chronos Corridor (Perspective),
/// plus smooth `fly_to_node` focus transitions.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CameraRig {
    pub active_dimension: ViewportDimension,
    /// Current morph weights `[w_2d, w_2_5d, w_3d]`, always summing to 1.0.
    pub morph_weights: [f32; 3],
    pub target_morph_weights: [f32; 3],
    pub eye: GVec3,
    pub target_eye: GVec3,
    pub look_at: GVec3,
    pub target_look_at: GVec3,
    pub up: GVec3,
    pub ortho_blend: f32,
    pub target_ortho_blend: f32,
    pub ortho_half_height: f32,
    pub fov_y_radians: f32,
    pub aspect_ratio: f32,
    pub orbit_yaw: f32,
    pub orbit_pitch: f32,
    pub orbit_distance: f32,
}

impl Default for CameraRig {
    fn default() -> Self {
        Self::new(ViewportDimension::D2_5, 16.0 / 9.0)
    }
}

impl CameraRig {
    pub fn new(initial_dim: ViewportDimension, aspect_ratio: f32) -> Self {
        let mut rig = Self {
            active_dimension: initial_dim,
            morph_weights: [0.0, 1.0, 0.0],
            target_morph_weights: [0.0, 1.0, 0.0],
            eye: GVec3::new(40.0, -55.0, 55.0),
            target_eye: GVec3::new(40.0, -55.0, 55.0),
            look_at: GVec3::new(40.0, 10.0, 0.0),
            target_look_at: GVec3::new(40.0, 10.0, 0.0),
            up: GVec3::new(0.0, 0.0, 1.0),
            ortho_blend: 0.4,
            target_ortho_blend: 0.4,
            ortho_half_height: 45.0,
            fov_y_radians: 48.0_f32.to_radians(),
            aspect_ratio: aspect_ratio.max(0.1),
            orbit_yaw: -0.14,
            orbit_pitch: 0.72,
            orbit_distance: 88.0,
        };
        rig.set_dimension(initial_dim);
        // Snap initial state to target
        rig.morph_weights = rig.target_morph_weights;
        rig.eye = rig.target_eye;
        rig.look_at = rig.target_look_at;
        rig.ortho_blend = rig.target_ortho_blend;
        rig
    }

    /// Updates spherical orbit angles `(yaw, pitch)` around `target_look_at` and recomputes `target_eye`
    /// using the right-handed spherical coordinate system (`+Z` up).
    pub fn set_orbit(&mut self, yaw: f32, pitch: f32) {
        self.orbit_yaw = yaw;
        self.orbit_pitch = pitch.clamp(0.32, 0.96);
        let sin_p = self.orbit_pitch;
        let cos_p = (1.0 - sin_p * sin_p).max(0.04).sqrt();
        let sin_y = self.orbit_yaw.sin();
        let cos_y = self.orbit_yaw.cos();
        let d = self.orbit_distance.max(20.0);
        self.target_eye = GVec3::new(
            self.target_look_at.x - d * sin_y * cos_p,
            self.target_look_at.y - d * cos_y * cos_p,
            self.target_look_at.z + d * sin_p,
        );
        self.up = GVec3::new(0.0, 0.0, 1.0);
    }

    /// Triggers `<300ms` spring morphing to the requested `ViewportDimension`.
    pub fn set_dimension(&mut self, dim: ViewportDimension) {
        self.active_dimension = dim;
        match dim {
            ViewportDimension::D2 => {
                self.target_morph_weights = [1.0, 0.0, 0.0];
                self.target_ortho_blend = 1.0;
                self.target_eye = GVec3::new(self.target_look_at.x, self.target_look_at.y, 100.0);
                self.up = GVec3::new(0.0, 1.0, 0.0);
            }
            ViewportDimension::D2_5 => {
                self.target_morph_weights = [0.0, 1.0, 0.0];
                self.target_ortho_blend = 0.35;
                self.set_orbit(self.orbit_yaw, self.orbit_pitch);
            }
            ViewportDimension::D3 => {
                self.target_morph_weights = [0.0, 0.0, 1.0];
                self.target_ortho_blend = 0.0;
                self.set_orbit(self.orbit_yaw, self.orbit_pitch);
            }
        }
    }

    /// Smoothly flies the camera focus to a specific node's current 3D position (`Camera Fly-To`).
    pub fn fly_to_position(&mut self, pos: GVec3) {
        self.target_look_at = pos;
        self.set_dimension(self.active_dimension);
    }

    /// Advances exponential spring interpolation so 99% convergence happens in `<300ms`.
    /// At `omega = 20.0`, `exp(-20.0 * 0.25s) = 0.0067` (< 1% remaining error in 250ms!).
    pub fn step(&mut self, dt_seconds: f32) {
        let alpha = 1.0 - (-22.0 * dt_seconds.clamp(0.0, 0.5)).exp();
        for i in 0..3 {
            self.morph_weights[i] += (self.target_morph_weights[i] - self.morph_weights[i]) * alpha;
        }
        // Normalize weights so they sum to 1.0
        let sum: f32 = self.morph_weights.iter().sum();
        if sum > 1e-5 {
            for w in &mut self.morph_weights {
                *w /= sum;
            }
        }

        self.ortho_blend += (self.target_ortho_blend - self.ortho_blend) * alpha;
        self.eye = self.eye.lerp(self.target_eye, alpha);
        self.look_at = self.look_at.lerp(self.target_look_at, alpha);
    }

    pub fn is_morph_settled(&self) -> bool {
        (0..3).all(|i| (self.morph_weights[i] - self.target_morph_weights[i]).abs() < 0.01)
            && (self.ortho_blend - self.target_ortho_blend).abs() < 0.01
    }

    /// Computes the interpolated world-space position of a node using current `morph_weights`.
    /// Used by both the 3D node mesh and the Card Texture quad in the same pass, guaranteeing
    /// 100% rigid lockstep (zero IPC/DOM jelly lag).
    pub fn interpolate_point(&self, p2d: CoreVec3, p2_5d: CoreVec3, p3d: CoreVec3) -> GVec3 {
        let w0 = self.morph_weights[0];
        let w1 = self.morph_weights[1];
        let w2 = self.morph_weights[2];
        GVec3::new(
            (p2d.x as f32) * w0 + (p2_5d.x as f32) * w1 + (p3d.x as f32) * w2,
            (p2d.y as f32) * w0 + (p2_5d.y as f32) * w1 + (p3d.y as f32) * w2,
            (p2d.z as f32) * w0 + (p2_5d.z as f32) * w1 + (p3d.z as f32) * w2,
        )
    }

    pub fn interpolate_node(&self, node: &NodeSpatialLayout) -> GVec3 {
        self.interpolate_point(node.pos_2d, node.pos_2_5d, node.pos_3d)
    }

    pub fn interpolate_bezier(
        &self,
        c2: &CubicBezier3D,
        c2_5: &CubicBezier3D,
        c3: &CubicBezier3D,
    ) -> [GVec3; 4] {
        [
            self.interpolate_point(c2.p0, c2_5.p0, c3.p0),
            self.interpolate_point(c2.p1, c2_5.p1, c3.p1),
            self.interpolate_point(c2.p2, c2_5.p2, c3.p2),
            self.interpolate_point(c2.p3, c2_5.p3, c3.p3),
        ]
    }

    /// Computes the blended View-Projection matrix for the current frame.
    pub fn view_proj_matrix(&self) -> Mat4 {
        let safe_up = if (self.eye - self.look_at)
            .normalize_or_zero()
            .abs_diff_eq(self.up, 1e-3)
        {
            GVec3::new(0.0, 1.0, 0.0)
        } else {
            self.up
        };
        let view = Mat4::look_at_rh(self.eye, self.look_at, safe_up);
        let persp = Mat4::perspective_rh(self.fov_y_radians, self.aspect_ratio, 0.5, 2000.0);
        let hw = self.ortho_half_height * self.aspect_ratio;
        let hh = self.ortho_half_height;
        let ortho = Mat4::orthographic_rh(-hw, hw, -hh, hh, -500.0, 2000.0);

        // Matrix linear blend between perspective and orthographic projections
        let b = self.ortho_blend.clamp(0.0, 1.0);
        let proj = Mat4::from_cols(
            persp.x_axis.lerp(ortho.x_axis, b),
            persp.y_axis.lerp(ortho.y_axis, b),
            persp.z_axis.lerp(ortho.z_axis, b),
            persp.w_axis.lerp(ortho.w_axis, b),
        );
        proj * view
    }
}
