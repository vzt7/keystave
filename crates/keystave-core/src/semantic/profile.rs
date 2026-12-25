//! Model-family embedding profiles: asymmetric query/document prefixes, calibrated default
//! similarity floors, and proactive chunk budgets for short-context models.

use super::config::DEFAULT_SEMANTIC_MIN_SCORE;
use super::EMBEDDING_CHUNK_CHARS;

const INSTRUCT_QUERY_PREFIX: &str =
    "Instruct: Given a search query, retrieve relevant passages that answer the query\nQuery: ";
const BGE_EN_QUERY_PREFIX: &str = "Represent this sentence for searching relevant passages: ";
const BGE_ZH_QUERY_PREFIX: &str = "为这个句子生成表示以用于检索相关文章：";

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ModelProfile {
    pub family: &'static str,
    /// Non-empty only when `document_prefix` alters indexed document text, so `model_key()`
    /// cleanly isolates prefixed caches without invalidating models that embed raw documents.
    pub doc_prefix_tag: &'static str,
    pub query_prefix: &'static str,
    pub document_prefix: &'static str,
    pub default_min_score: f64,
    pub max_chunk_chars: usize,
}

impl ModelProfile {
    pub fn overlap_chars(&self) -> usize {
        if self.max_chunk_chars == EMBEDDING_CHUNK_CHARS {
            super::EMBEDDING_OVERLAP_CHARS
        } else {
            (self.max_chunk_chars / 20)
                .max(16)
                .min(self.max_chunk_chars / 2)
        }
    }

    pub fn format_query(&self, text: &str) -> String {
        apply_prefix(self.query_prefix, text)
    }

    pub fn format_document(&self, text: &str) -> String {
        apply_prefix(self.document_prefix, text)
    }
}

fn apply_prefix(prefix: &str, text: &str) -> String {
    if prefix.is_empty() {
        return text.to_owned();
    }
    let trimmed = text.trim_start();
    if already_prefixed(prefix, trimmed) {
        return text.to_owned();
    }
    let mut out = String::with_capacity(prefix.len() + text.len());
    out.push_str(prefix);
    out.push_str(text);
    out
}

fn already_prefixed(prefix: &str, text: &str) -> bool {
    if prefix.starts_with("Instruct:") {
        return text
            .get(..9)
            .is_some_and(|head| head.eq_ignore_ascii_case("instruct:"));
    }
    if prefix.is_ascii() {
        return text
            .get(..prefix.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(prefix));
    }
    text.starts_with(prefix)
}

fn canonical_model_base(model: &str) -> (&str, &str) {
    let trimmed = model.trim();
    let after_slash = trimmed.rsplit('/').next().unwrap_or(trimmed);
    after_slash.split_once(':').unwrap_or((after_slash, ""))
}

pub fn model_profile(model: &str) -> ModelProfile {
    let lower = model.trim().to_ascii_lowercase();
    let (base, tag) = canonical_model_base(&lower);

    if base == "bge-m3" || base.starts_with("bge-m3-") || base.starts_with("bge-m3_") {
        return ModelProfile {
            family: "bge-m3",
            doc_prefix_tag: "",
            query_prefix: "",
            document_prefix: "",
            default_min_score: DEFAULT_SEMANTIC_MIN_SCORE,
            max_chunk_chars: EMBEDDING_CHUNK_CHARS,
        };
    }

    if base.starts_with("text-embedding-3-") {
        return ModelProfile {
            family: "openai-v3",
            doc_prefix_tag: "",
            query_prefix: "",
            document_prefix: "",
            default_min_score: 0.30,
            max_chunk_chars: EMBEDDING_CHUNK_CHARS,
        };
    }

    if base == "text-embedding-ada-002" {
        return ModelProfile {
            family: "openai-ada",
            doc_prefix_tag: "",
            query_prefix: "",
            document_prefix: "",
            default_min_score: 0.72,
            max_chunk_chars: EMBEDDING_CHUNK_CHARS,
        };
    }

    if base.starts_with("qwen3-embedding") {
        return ModelProfile {
            family: "qwen3-embedding",
            doc_prefix_tag: "",
            query_prefix: INSTRUCT_QUERY_PREFIX,
            document_prefix: "",
            default_min_score: 0.40,
            max_chunk_chars: EMBEDDING_CHUNK_CHARS,
        };
    }

    if base.contains("e5-") && base.contains("instruct") {
        return ModelProfile {
            family: "e5-instruct",
            doc_prefix_tag: "",
            query_prefix: INSTRUCT_QUERY_PREFIX,
            document_prefix: "",
            default_min_score: 0.55,
            max_chunk_chars: if base.contains("mistral") {
                EMBEDDING_CHUNK_CHARS
            } else {
                480
            },
        };
    }

    if base.starts_with("multilingual-e5-")
        || base.starts_with("e5-small")
        || base.starts_with("e5-base")
        || base.starts_with("e5-large")
    {
        return ModelProfile {
            family: "e5",
            doc_prefix_tag: "e5-passage",
            query_prefix: "query: ",
            document_prefix: "passage: ",
            default_min_score: 0.72,
            max_chunk_chars: 480,
        };
    }

    if base.starts_with("nomic-embed-text") {
        let is_v2 = base.contains("-v2") || tag.starts_with("v2");
        return ModelProfile {
            family: "nomic-embed",
            doc_prefix_tag: "nomic-doc",
            query_prefix: "search_query: ",
            document_prefix: "search_document: ",
            default_min_score: DEFAULT_SEMANTIC_MIN_SCORE,
            max_chunk_chars: if is_v2 { 480 } else { EMBEDDING_CHUNK_CHARS },
        };
    }

    if matches!(base, "bge-small" | "bge-base" | "bge-large")
        || base.starts_with("bge-small-")
        || base.starts_with("bge-base-")
        || base.starts_with("bge-large-")
    {
        let query_prefix = if base.contains("-zh") {
            BGE_ZH_QUERY_PREFIX
        } else {
            BGE_EN_QUERY_PREFIX
        };
        return ModelProfile {
            family: "bge-v1.5",
            doc_prefix_tag: "",
            query_prefix,
            document_prefix: "",
            default_min_score: DEFAULT_SEMANTIC_MIN_SCORE,
            max_chunk_chars: 480,
        };
    }

    if base.starts_with("mxbai-embed") {
        return ModelProfile {
            family: "mxbai-embed",
            doc_prefix_tag: "",
            query_prefix: BGE_EN_QUERY_PREFIX,
            document_prefix: "",
            default_min_score: DEFAULT_SEMANTIC_MIN_SCORE,
            max_chunk_chars: 480,
        };
    }

    if base.starts_with("snowflake-arctic-embed") {
        let is_v2 = base.contains("2") || tag.contains("2");
        return ModelProfile {
            family: "snowflake-arctic",
            doc_prefix_tag: "",
            query_prefix: BGE_EN_QUERY_PREFIX,
            document_prefix: "",
            default_min_score: 0.45,
            max_chunk_chars: if is_v2 { EMBEDDING_CHUNK_CHARS } else { 480 },
        };
    }

    if base.starts_with("embeddinggemma") || base.starts_with("embedding-gemma") {
        return ModelProfile {
            family: "embeddinggemma",
            doc_prefix_tag: "gemma-doc",
            query_prefix: "task: search result | query: ",
            document_prefix: "title: none | text: ",
            default_min_score: 0.40,
            max_chunk_chars: EMBEDDING_CHUNK_CHARS,
        };
    }

    if base == "all-minilm"
        || base.starts_with("all-minilm-")
        || base.contains("multilingual-minilm")
    {
        return ModelProfile {
            family: "minilm",
            doc_prefix_tag: "",
            query_prefix: "",
            document_prefix: "",
            default_min_score: 0.42,
            max_chunk_chars: if base.contains("multilingual") {
                120
            } else {
                220
            },
        };
    }

    ModelProfile {
        family: "generic",
        doc_prefix_tag: "",
        query_prefix: "",
        document_prefix: "",
        default_min_score: DEFAULT_SEMANTIC_MIN_SCORE,
        max_chunk_chars: EMBEDDING_CHUNK_CHARS,
    }
}

pub fn recommended_min_score_for_model(model: &str) -> f64 {
    model_profile(model).default_min_score
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_major_embedding_families_with_namespaces_and_tags() {
        let openai = model_profile("openai/text-embedding-3-small");
        assert_eq!(openai.family, "openai-v3");
        assert!((openai.default_min_score - 0.30).abs() < 1e-6);
        assert_eq!(openai.query_prefix, "");
        assert_eq!(openai.document_prefix, "");
        assert_eq!(openai.max_chunk_chars, EMBEDDING_CHUNK_CHARS);

        let qwen = model_profile("qwen3-embedding:0.6b");
        assert_eq!(qwen.family, "qwen3-embedding");
        assert!((qwen.default_min_score - 0.40).abs() < 1e-6);
        assert!(qwen.query_prefix.starts_with("Instruct:"));
        assert_eq!(qwen.document_prefix, "");
        assert_eq!(qwen.doc_prefix_tag, "");

        let e5 = model_profile("intfloat/multilingual-e5-small");
        assert_eq!(e5.family, "e5");
        assert_eq!(e5.query_prefix, "query: ");
        assert_eq!(e5.document_prefix, "passage: ");
        assert_eq!(e5.doc_prefix_tag, "e5-passage");
        assert_eq!(e5.max_chunk_chars, 480);

        let nomic = model_profile("nomic-embed-text:latest");
        assert_eq!(nomic.family, "nomic-embed");
        assert_eq!(nomic.query_prefix, "search_query: ");
        assert_eq!(nomic.document_prefix, "search_document: ");
        assert_eq!(nomic.doc_prefix_tag, "nomic-doc");
        assert_eq!(nomic.max_chunk_chars, EMBEDDING_CHUNK_CHARS);

        let nomic_v2 = model_profile("nomic-embed-text-v2-moe");
        assert_eq!(nomic_v2.max_chunk_chars, 480);

        let bge_zh = model_profile("BAAI/bge-large-zh-v1.5");
        assert_eq!(bge_zh.family, "bge-v1.5");
        assert_eq!(bge_zh.query_prefix, BGE_ZH_QUERY_PREFIX);
        assert_eq!(bge_zh.document_prefix, "");
        assert_eq!(bge_zh.max_chunk_chars, 480);

        let bge_m3 = model_profile("BAAI/bge-m3:latest");
        assert_eq!(bge_m3.family, "bge-m3");
        assert_eq!(bge_m3.query_prefix, "");
        assert!((bge_m3.default_min_score - 0.48).abs() < 1e-6);
        assert_eq!(bge_m3.max_chunk_chars, EMBEDDING_CHUNK_CHARS);

        let mxbai = model_profile("mxbai-embed-large");
        assert_eq!(mxbai.family, "mxbai-embed");
        assert_eq!(mxbai.query_prefix, BGE_EN_QUERY_PREFIX);
        assert_eq!(mxbai.max_chunk_chars, 480);

        let custom = model_profile("source-test-model");
        assert_eq!(custom.family, "generic");
        assert_eq!(custom.query_prefix, "");
        assert_eq!(custom.document_prefix, "");
        assert!((custom.default_min_score - 0.48).abs() < 1e-6);
        assert_eq!(custom.max_chunk_chars, EMBEDDING_CHUNK_CHARS);
    }

    #[test]
    fn prefix_application_is_idempotent() {
        let e5 = model_profile("multilingual-e5-small");
        assert_eq!(e5.format_query("hello"), "query: hello");
        assert_eq!(e5.format_query("Query: hello"), "Query: hello");
        assert_eq!(e5.format_document("world"), "passage: world");
        assert_eq!(e5.format_document("passage: world"), "passage: world");

        let qwen = model_profile("qwen3-embedding:0.6b");
        let prefixed = qwen.format_query("hello");
        assert_eq!(qwen.format_query(&prefixed), prefixed);
        assert_eq!(
            qwen.format_query("Instruct: custom\nQuery: hi"),
            "Instruct: custom\nQuery: hi"
        );
    }
}
