use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::time::Duration;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::ast::{CaseMetaPatch, UpsertNodeInput};
use crate::error::Result;
use crate::graph::RecallResponse;
use crate::mode::ModeSchema;
use crate::vault::{RouterSection, UpsertCaseRequest};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StructuringContext {
    pub case_id: String,
    pub section_heading: Option<String>,
    pub raw_text: String,
}

pub struct StructurerRouter {
    config: RouterSection,
}

impl StructurerRouter {
    pub fn new(config: RouterSection) -> Self {
        Self { config }
    }

    pub fn config(&self) -> &RouterSection {
        &self.config
    }

    /// Resolves the API key directly from `config.api_key` in `.keystave/config.toml`,
    /// falling back to `config.api_key_env` only if `api_key` is empty.
    pub fn resolve_api_key(&self) -> Option<String> {
        if !self.config.api_key.trim().is_empty() {
            return Some(self.config.api_key.trim().to_string());
        }
        if self.config.api_key_env.trim().is_empty() {
            return None;
        }
        std::env::var(self.config.api_key_env.trim())
            .ok()
            .filter(|v| !v.trim().is_empty())
    }

    /// Builds the system prompt combining the active `ModeSchema`'s `structuring_guide`
    /// and any high-priority `principles` recalled from the Vault.
    pub fn build_system_prompt(
        &self,
        mode_schema: &ModeSchema,
        recall: Option<&RecallResponse>,
    ) -> String {
        let mut prompt = format!(
            "You are Keystave's Bi-Temporal Case Structurer operating in Mode `{}` ({}).\n\n{}\n",
            mode_schema.id, mode_schema.name, mode_schema.structuring_guide
        );

        if let Some(ctx) = recall {
            if !ctx.matched_principles.is_empty() {
                prompt
                    .push_str("\nRelevant Vault Principles (link via `links` when applicable):\n");
                for p in &ctx.matched_principles {
                    prompt.push_str(&format!("- #{}: {} — {}\n", p.id, p.title, p.content));
                }
            }
        }

        prompt.push_str(
            "\nRespond ONLY with a valid JSON object matching `UpsertCaseRequest` schema: \
            `{\"case_id\": \"...\", \"nodes\": [{\"id\": \"...\", \"node_type\": \"...\", \"event_time\": \"YYYY-MM-DD\", \"entities\": [\"...\"], \"content\": \"...\", \"causes\": [\"...\"], \"links\": [\"...\"]}]}`.",
        );
        prompt
    }

    /// Converts unstructured natural language (`Cmd+K` dump or CLI input) into a structured
    /// `UpsertCaseRequest`. Attempts the configured local Ollama / BYOK HTTP endpoint first,
    /// and falls back to the deterministic local offline parser if unreachable.
    pub fn structure_natural_language(
        &self,
        ctx: &StructuringContext,
        mode_schema: &ModeSchema,
        recall: Option<&RecallResponse>,
        default_date: &str,
    ) -> Result<UpsertCaseRequest> {
        let sys_prompt = self.build_system_prompt(mode_schema, recall);

        if let Ok(req) = self.try_http_completion(&sys_prompt, ctx) {
            return Ok(req);
        }

        Ok(self.structure_offline_deterministic(ctx, mode_schema, recall, default_date))
    }

    /// Sends an OpenAI/Ollama-compatible `/v1/chat/completions` HTTP request over local or configured TCP socket.
    fn try_http_completion(
        &self,
        system_prompt: &str,
        ctx: &StructuringContext,
    ) -> std::result::Result<UpsertCaseRequest, String> {
        let url = self.config.base_url.trim().trim_end_matches('/');
        let stripped = url
            .strip_prefix("http://")
            .ok_or_else(|| "Only http:// local endpoint or offline fallback supported without external TLS client".to_string())?;

        let (host_port, base_path) = match stripped.find('/') {
            Some(idx) => (&stripped[..idx], &stripped[idx..]),
            None => (stripped, ""),
        };

        let endpoint_path = if base_path.ends_with("/chat/completions") {
            base_path.to_string()
        } else {
            format!("{base_path}/chat/completions")
        };

        let addr: SocketAddr = host_port
            .to_socket_addrs()
            .map_err(|e| e.to_string())?
            .next()
            .ok_or_else(|| "Could not resolve host".to_string())?;

        let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(400))
            .map_err(|e| e.to_string())?;
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .map_err(|e| e.to_string())?;
        stream
            .set_write_timeout(Some(Duration::from_secs(2)))
            .map_err(|e| e.to_string())?;

        let body_json = json!({
            "model": self.config.model,
            "temperature": 0.0,
            "response_format": { "type": "json_object" },
            "messages": [
                { "role": "system", "content": system_prompt },
                { "role": "user", "content": format!("case_id: {}\ninput: {}", ctx.case_id, ctx.raw_text) }
            ]
        });
        let body_bytes = serde_json::to_vec(&body_json).map_err(|e| e.to_string())?;

        let mut auth_header = String::new();
        if let Some(key) = self.resolve_api_key() {
            auth_header = format!("Authorization: Bearer {key}\r\n");
        }

        let request_str = format!(
            "POST {endpoint_path} HTTP/1.1\r\n\
             Host: {host_port}\r\n\
             Content-Type: application/json\r\n\
             {auth_header}\
             Content-Length: {}\r\n\
             Connection: close\r\n\r\n",
            body_bytes.len()
        );

        let mut full_req = request_str.into_bytes();
        full_req.extend_from_slice(&body_bytes);

        stream.write_all(&full_req).map_err(|e| e.to_string())?;
        stream.flush().map_err(|e| e.to_string())?;

        let mut raw_resp = String::new();
        stream
            .read_to_string(&mut raw_resp)
            .map_err(|e| e.to_string())?;

        let (_, http_body) = raw_resp
            .split_once("\r\n\r\n")
            .or_else(|| raw_resp.split_once("\n\n"))
            .ok_or_else(|| "Invalid HTTP response".to_string())?;

        let resp_val: Value = serde_json::from_str(http_body.trim()).map_err(|e| e.to_string())?;
        let content_str = resp_val
            .get("choices")
            .and_then(|c| c.get(0))
            .and_then(|c| c.get("message"))
            .and_then(|m| m.get("content"))
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing choices[0].message.content".to_string())?;

        let mut parsed_req: UpsertCaseRequest =
            serde_json::from_str(content_str.trim()).map_err(|e| e.to_string())?;
        if parsed_req.case_id.trim().is_empty() {
            parsed_req.case_id = ctx.case_id.clone();
        }
        if parsed_req.section_heading.is_none() {
            parsed_req.section_heading = ctx.section_heading.clone();
        }
        Ok(parsed_req)
    }

    /// 100% offline deterministic Chinese/English semantic parser.
    /// Splits natural language clauses, extracts `@YYYY-MM-DD` dates and `@Entity` actors,
    /// classifies each clause into Layer 1~4 according to `ModeSchema`, and wires causal chains.
    pub fn structure_offline_deterministic(
        &self,
        ctx: &StructuringContext,
        mode_schema: &ModeSchema,
        recall: Option<&RecallResponse>,
        default_date: &str,
    ) -> UpsertCaseRequest {
        let date_re = Regex::new(r"@?(\d{4}-\d{2}-\d{2})").unwrap();
        let entity_re =
            Regex::new(r"@([^\s,，。；;！!？?()（）0-9][^\s,，。；;！!？?()（）]*)").unwrap();

        let pick_layer_tag = |layer: u8, fallback: &str| -> String {
            mode_schema
                .layers
                .get(&layer)
                .and_then(|l| {
                    l.node_types
                        .iter()
                        .find(|t| t.is_ascii())
                        .or_else(|| l.node_types.first())
                })
                .cloned()
                .unwrap_or_else(|| fallback.to_string())
        };
        let l1_type = pick_layer_tag(1, "fact");
        let l2_type = pick_layer_tag(2, "note");
        let l3_type = pick_layer_tag(3, "idea");
        let l4_type = pick_layer_tag(4, "decision");

        // Extract global entities mentioned anywhere in the raw text so clauses inherit context
        let global_entities: Vec<String> = entity_re
            .captures_iter(&ctx.raw_text)
            .map(|c| c[1].to_string())
            .collect();

        let clauses: Vec<&str> = ctx
            .raw_text
            .split(['。', '；', ';', '\n'])
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();

        let mut nodes = Vec::new();
        let mut prev_node_id: Option<String> = None;

        for (idx, clause) in clauses.iter().enumerate() {
            let event_time = date_re
                .captures(clause)
                .map(|c| c[1].to_string())
                .unwrap_or_else(|| default_date.to_string());

            let mut entities: Vec<String> = entity_re
                .captures_iter(clause)
                .map(|c| c[1].to_string())
                .collect();
            if entities.is_empty() && !global_entities.is_empty() {
                entities.push(global_entities[0].clone());
            }

            let node_type = if clause.contains("决定")
                || clause.contains("拍板")
                || clause.contains("立即")
                || clause.contains("启动")
                || clause.contains("拒绝")
                || clause.to_ascii_lowercase().contains("decide")
            {
                l4_type.clone()
            } else if clause.contains("猜想")
                || clause.contains("也许")
                || clause.contains("觉得")
                || clause.contains("应该会")
                || clause.contains("脑洞")
            {
                l3_type.clone()
            } else if clause.contains("说明")
                || clause.contains("属于")
                || clause.contains("因为")
                || clause.contains("推演")
                || clause.contains("判断")
                || clause.contains("分析")
            {
                l2_type.clone()
            } else {
                l1_type.clone()
            };

            let prefix: String = node_type
                .chars()
                .find(|c| c.is_ascii_alphanumeric())
                .map(|c| c.to_ascii_lowercase().to_string())
                .unwrap_or_else(|| "n".to_string());
            let node_id = format!("{prefix}-auto-{:02}", idx + 1);

            let causes = if let Some(ref prev) = prev_node_id {
                vec![format!("#{prev}")]
            } else {
                Vec::new()
            };

            let mut links = Vec::new();
            if node_type == l4_type {
                if let Some(r) = recall {
                    for p in &r.matched_principles {
                        links.push(format!("#{}", p.id));
                    }
                }
            }

            // Strip inline `@entity` or `@date` prefixes from content if redundant, or keep clean text
            let clean_content = clause.replace('@', "").trim().to_string();

            let (_, default_folded) = mode_schema.resolve_node_type(&node_type);
            nodes.push(UpsertNodeInput {
                id: node_id.clone(),
                node_type,
                event_time: Some(event_time),
                entities,
                is_folded: Some(default_folded),
                recorded_at: None,
                invalidated_at: None,
                content: clean_content,
                causes,
                supports: Vec::new(),
                depends_on: Vec::new(),
                links,
                falsifies: Vec::new(),
                supersedes: Vec::new(),
                sources: Vec::new(),
            });

            prev_node_id = Some(node_id);
        }

        UpsertCaseRequest {
            case_id: ctx.case_id.clone(),
            case_meta: Some(CaseMetaPatch {
                title: Some(ctx.case_id.clone()),
                mode: Some(mode_schema.id.clone()),
                track: None,
                tags: None,
                status: Some("active".to_string()),
                summary: None,
            }),
            branch_id: "main".to_string(),
            section_heading: ctx.section_heading.clone(),
            nodes,
        }
    }
}
