use std::collections::HashMap;

use serde::{Deserialize, Serialize};

pub const ATLAS_WIDTH: u32 = 2048;
pub const ATLAS_HEIGHT: u32 = 2048;
pub const CARD_SLOT_WIDTH: u32 = 128;
pub const CARD_SLOT_HEIGHT: u32 = 64;
pub const ATLAS_COLS: u32 = ATLAS_WIDTH / CARD_SLOT_WIDTH; // 16 columns
pub const ATLAS_ROWS: u32 = ATLAS_HEIGHT / CARD_SLOT_HEIGHT; // 32 rows -> 512 card slots per page

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CardAtlasSlot {
    pub slot_index: u32,
    /// Normalized UV rect `[u0, v0, u1, v1]` in `[0.0, 1.0]`.
    pub uv_rect: [f32; 4],
    pub pixel_x: u32,
    pub pixel_y: u32,
}

/// Manages the GPU Card Texture Atlas (`2048x2048` RGBA8) for high-DPI CJK node cards
/// rasterized by the Offscreen 2D `<canvas>` (or procedural fallback in headless mode).
pub struct CardTextureAtlas {
    slots: HashMap<String, CardAtlasSlot>,
    next_slot: u32,
    cpu_buffer: Vec<u8>,
    dirty: bool,
}

impl Default for CardTextureAtlas {
    fn default() -> Self {
        Self::new()
    }
}

impl CardTextureAtlas {
    pub fn new() -> Self {
        Self {
            slots: HashMap::new(),
            next_slot: 0,
            cpu_buffer: vec![0u8; (ATLAS_WIDTH * ATLAS_HEIGHT * 4) as usize],
            dirty: true,
        }
    }

    pub fn card_count(&self) -> usize {
        self.slots.len()
    }

    pub fn is_dirty(&self) -> bool {
        self.dirty
    }

    pub fn clear_dirty(&mut self) {
        self.dirty = false;
    }

    pub fn raw_rgba_bytes(&self) -> &[u8] {
        &self.cpu_buffer
    }

    /// Allocates or retrieves the `CardAtlasSlot` for `node_id`.
    /// If newly allocated, initializes a crisp default card texture in the atlas buffer.
    pub fn get_or_allocate_slot(&mut self, node_id: &str, title_hint: &str) -> CardAtlasSlot {
        if let Some(&slot) = self.slots.get(node_id) {
            return slot;
        }

        let max_slots = ATLAS_COLS * ATLAS_ROWS;
        let idx = self.next_slot % max_slots;
        self.next_slot += 1;

        let col = idx % ATLAS_COLS;
        let row = idx / ATLAS_COLS;
        let px = col * CARD_SLOT_WIDTH;
        let py = row * CARD_SLOT_HEIGHT;

        let u0 = px as f32 / ATLAS_WIDTH as f32;
        let v0 = py as f32 / ATLAS_HEIGHT as f32;
        let u1 = (px + CARD_SLOT_WIDTH) as f32 / ATLAS_WIDTH as f32;
        let v1 = (py + CARD_SLOT_HEIGHT) as f32 / ATLAS_HEIGHT as f32;

        let slot = CardAtlasSlot {
            slot_index: idx,
            uv_rect: [u0, v0, u1, v1],
            pixel_x: px,
            pixel_y: py,
        };

        self.slots.insert(node_id.to_string(), slot);
        self.rasterize_fallback_card_into_slot(slot, node_id, title_hint);
        self.dirty = true;
        slot
    }

    /// Uploads a rasterized RGBA8 bitmap (`CARD_SLOT_WIDTH x CARD_SLOT_HEIGHT`) from Offscreen 2D `<canvas>`
    /// into the node's atlas slot.
    pub fn upload_card_rgba8(
        &mut self,
        node_id: &str,
        width: u32,
        height: u32,
        rgba_data: &[u8],
    ) -> CardAtlasSlot {
        let slot = self.get_or_allocate_slot(node_id, node_id);
        let copy_w = width.min(CARD_SLOT_WIDTH);
        let copy_h = height.min(CARD_SLOT_HEIGHT);

        for y in 0..copy_h {
            let src_offset = (y * width * 4) as usize;
            let dst_offset = (((slot.pixel_y + y) * ATLAS_WIDTH + slot.pixel_x) * 4) as usize;
            let row_bytes = (copy_w * 4) as usize;
            if src_offset + row_bytes <= rgba_data.len()
                && dst_offset + row_bytes <= self.cpu_buffer.len()
            {
                self.cpu_buffer[dst_offset..dst_offset + row_bytes]
                    .copy_from_slice(&rgba_data[src_offset..src_offset + row_bytes]);
            }
        }

        self.dirty = true;
        slot
    }

    fn rasterize_fallback_card_into_slot(
        &mut self,
        slot: CardAtlasSlot,
        node_id: &str,
        title_hint: &str,
    ) {
        // Draw a sleek dark card frame with glowing border and deterministic glyph bars representing CJK text
        let hash = simple_hash(node_id) ^ simple_hash(title_hint);
        let accent_r = 120 + ((hash & 0x7F) as u8);
        let accent_g = 150 + (((hash >> 8) & 0x5F) as u8);
        let accent_b = 210u8;

        for y in 0..CARD_SLOT_HEIGHT {
            for x in 0..CARD_SLOT_WIDTH {
                let dst = (((slot.pixel_y + y) * ATLAS_WIDTH + (slot.pixel_x + x)) * 4) as usize;
                let is_border = !(2..CARD_SLOT_WIDTH - 2).contains(&x)
                    || !(2..CARD_SLOT_HEIGHT - 2).contains(&y);
                let is_header_bar = (6..14).contains(&y) && (8..48).contains(&x);
                let is_cjk_line = (24..34).contains(&y)
                    && (8..116).contains(&x)
                    && !(x + (hash as u32)).is_multiple_of(7);

                if is_border {
                    self.cpu_buffer[dst] = accent_r;
                    self.cpu_buffer[dst + 1] = accent_g;
                    self.cpu_buffer[dst + 2] = accent_b;
                    self.cpu_buffer[dst + 3] = 255;
                } else if is_header_bar {
                    self.cpu_buffer[dst] = accent_r;
                    self.cpu_buffer[dst + 1] = accent_g;
                    self.cpu_buffer[dst + 2] = 100;
                    self.cpu_buffer[dst + 3] = 240;
                } else if is_cjk_line {
                    self.cpu_buffer[dst] = 235;
                    self.cpu_buffer[dst + 1] = 240;
                    self.cpu_buffer[dst + 2] = 248;
                    self.cpu_buffer[dst + 3] = 255;
                } else {
                    self.cpu_buffer[dst] = 16;
                    self.cpu_buffer[dst + 1] = 22;
                    self.cpu_buffer[dst + 2] = 34;
                    self.cpu_buffer[dst + 3] = 230;
                }
            }
        }
    }
}

fn simple_hash(s: &str) -> u64 {
    let mut h = 0xcbf29ce484222325u64;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}
