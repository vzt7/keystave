use std::io::{Read, Write};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::time::Duration;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::ast::{CaseMetaPatch, UpsertNodeInput};
use crate::error::Result;
use crate::graph::RecallResponse;
use crate::mode::{ModeSchema, NodeClass, NodeMaturity};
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

/// The capture client speaks plain HTTP and only the OpenAI chat protocol.
/// Parse the socket address here so no hostname can trigger external DNS or
/// resolve to a different address between the keyring check and the request.
struct LocalEndpoint<'a> {
    authority: &'a str,
    base_path: &'a str,
    addr: SocketAddr,
    localhost: bool,
}

impl<'a> LocalEndpoint<'a> {
    fn parse(config: &'a RouterSection) -> Option<Self> {
        if !matches!(
            config.provider.trim().to_ascii_lowercase().as_str(),
            "openai"
                | "openai-compatible"
                | "ollama"
                | "lmstudio"
                | "magpie"
                | "deepseek"
                | "openrouter"
        ) {
            return None;
        }
        let url = config
            .base_url
            .trim()
            .trim_end_matches('/')
            .strip_prefix("http://")?;
        if url
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '?' | '#' | '\\'))
        {
            return None;
        }
        let (authority, base_path) = url.split_at(url.find('/').unwrap_or(url.len()));
        let (host, port) = authority.rsplit_once(':')?;
        let localhost = host.eq_ignore_ascii_case("localhost");
        let addr = if localhost && port.bytes().all(|b| b.is_ascii_digit()) {
            SocketAddr::from((Ipv4Addr::LOCALHOST, port.parse().ok()?))
        } else {
            authority.parse::<SocketAddr>().ok()?
        };
        (addr.ip().is_loopback() && addr.port() != 0).then_some(Self {
            authority,
            base_path,
            addr,
            localhost,
        })
    }

    fn connect(&self) -> std::io::Result<TcpStream> {
        let timeout = Duration::from_millis(400);
        match TcpStream::connect_timeout(&self.addr, timeout) {
            Err(_) if self.localhost => TcpStream::connect_timeout(
                &SocketAddr::from((Ipv6Addr::LOCALHOST, self.addr.port())),
                timeout,
            ),
            result => result,
        }
    }
}

impl StructurerRouter {
    pub fn new(config: RouterSection) -> Self {
        Self { config }
    }

    pub fn config(&self) -> &RouterSection {
        &self.config
    }

    pub fn resolve_api_key(&self) -> Option<String> {
        self.config.resolve_api_key()
    }

    /// Hosts can skip unlocking the secret store for offline-only captures.
    pub fn supports_endpoint(config: &RouterSection) -> bool {
        LocalEndpoint::parse(config).is_some()
    }

    pub fn build_system_prompt(
        &self,
        mode_schema: &ModeSchema,
        recall: Option<&RecallResponse>,
    ) -> String {
        let mut prompt = format!(
            "You are Keystave's Bi-Temporal Case Structurer operating in Mode `{}` ({}).\n\n{}\n",
            mode_schema.id,
            mode_schema.name.for_lang("zh"),
            mode_schema.structuring_guide.for_lang("zh")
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
            `{\"case_id\": \"...\", \"nodes\": [{\"id\": \"...\", \"kind\": \"...\", \"event_time\": \"YYYY-MM-DD\", \"entities\": [\"...\"], \"content\": \"...\", \"causes\": [\"...\"], \"links\": [\"...\"]}]}`.",
        );
        prompt
    }

    pub fn structure_natural_language(
        &self,
        ctx: &StructuringContext,
        mode_schema: &ModeSchema,
        recall: Option<&RecallResponse>,
        default_date: &str,
    ) -> Result<UpsertCaseRequest> {
        if let Ok(req) = self.try_http_completion(ctx, mode_schema, recall) {
            return Ok(req);
        }

        Ok(self.structure_offline_deterministic(ctx, mode_schema, recall, default_date))
    }

    fn try_http_completion(
        &self,
        ctx: &StructuringContext,
        mode_schema: &ModeSchema,
        recall: Option<&RecallResponse>,
    ) -> std::result::Result<UpsertCaseRequest, String> {
        let endpoint = LocalEndpoint::parse(&self.config).ok_or("Unsupported capture endpoint")?;
        let api_key = self.config.api_key_for_request()?;
        if api_key
            .as_deref()
            .is_some_and(|key| key.chars().any(char::is_control))
        {
            return Err("Invalid capture API key".into());
        }
        let host_port = endpoint.authority;
        let base_path = endpoint.base_path;

        let endpoint_path = if base_path.ends_with("/chat/completions") {
            base_path.to_string()
        } else {
            format!("{base_path}/chat/completions")
        };

        let mut stream = endpoint.connect().map_err(|e| e.to_string())?;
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
                { "role": "system", "content": self.build_system_prompt(mode_schema, recall) },
                { "role": "user", "content": format!("case_id: {}\ninput: {}", ctx.case_id, ctx.raw_text) }
            ]
        });
        let body_bytes = serde_json::to_vec(&body_json).map_err(|e| e.to_string())?;

        let mut auth_header = String::new();
        if let Some(key) = api_key {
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

        let evidence_kind = mode_schema.preferred_kind_for_class(NodeClass::Evidence, true);
        let claim_kind = mode_schema.preferred_kind_for_class(NodeClass::Claim, true);
        let option_kind = mode_schema.preferred_kind_for_class(NodeClass::Option, true);
        let decision_kind = mode_schema.preferred_kind_for_class(NodeClass::Decision, true);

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
        // A caller may upsert this deterministic draft directly. Scope the
        // provisional ids to the input so a different draft cannot replace it.
        let scope = blake3::hash(
            format!(
                "{}\0{}\0{}\0{}",
                ctx.case_id,
                ctx.section_heading.as_deref().unwrap_or_default(),
                default_date,
                ctx.raw_text
            )
            .as_bytes(),
        )
        .to_hex();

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

            let (kind, is_draft) = if clause.contains("决定")
                || clause.contains("拍板")
                || clause.contains("立即")
                || clause.contains("启动")
                || clause.contains("拒绝")
                || clause.to_ascii_lowercase().contains("decide")
            {
                (decision_kind.clone(), false)
            } else if clause.contains("猜想")
                || clause.contains("也许")
                || clause.contains("觉得")
                || clause.contains("应该会")
                || clause.contains("脑洞")
            {
                ("idea".to_string(), true)
            } else if clause.contains("方案")
                || clause.contains("备选")
                || clause.contains("预案")
                || clause.contains("或者")
            {
                (option_kind.clone(), true)
            } else if clause.contains("说明")
                || clause.contains("属于")
                || clause.contains("因为")
                || clause.contains("推演")
                || clause.contains("判断")
                || clause.contains("分析")
            {
                (claim_kind.clone(), false)
            } else {
                (evidence_kind.clone(), false)
            };

            let prefix = mode_schema.resolve_kind(&kind).class.id_prefix();
            let node_id = format!("{prefix}-auto-{:02}-{}", idx + 1, &scope[..16]);

            let causes = if let Some(ref prev) = prev_node_id {
                vec![format!("#{prev}")]
            } else {
                Vec::new()
            };

            let mut links = Vec::new();
            if kind == decision_kind {
                if let Some(r) = recall {
                    for p in &r.matched_principles {
                        links.push(format!("#{}", p.id));
                    }
                }
            }

            let clean_content = clause.replace('@', "").trim().to_string();

            nodes.push(UpsertNodeInput {
                id: node_id.clone(),
                kind,
                event_time: Some(event_time),
                entities,
                is_folded: Some(is_draft),
                maturity: is_draft.then_some(NodeMaturity::Draft),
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
                track: None,
                tags: None,
                status: Some("active".to_string()),
                summary: None,
            }),
            branch_id: "main".to_string(),
            section_heading: ctx.section_heading.clone(),
            nodes,
            principles_file: None,
            principles: Vec::new(),
            promote_node_ids: Vec::new(),
            allow_replace_edges: false,
        }
    }
}
