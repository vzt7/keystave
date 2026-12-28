use std::fs;
use std::io::ErrorKind;
use std::net::TcpListener;

use keystave_core::{RouterSection, StructurerRouter, Vault};

#[test]
fn disabled_router_has_no_chat_model_default() {
    let router = RouterSection::default();
    assert!(!router.enabled);
    assert!(router.model.is_empty());
    assert!(router.models.is_empty());
    assert!(router.normalized_models().is_empty());
}

#[test]
fn normalizing_models_preserves_order_and_includes_legacy_selections() {
    let mut router = RouterSection {
        model: " middle ".into(),
        models: [" first ", "middle", "", "first", "last"]
            .map(String::from)
            .to_vec(),
        ..Default::default()
    };
    assert_eq!(router.normalized_models(), ["first", "middle", "last"]);
    router.model = "legacy".into();
    assert_eq!(
        router.normalized_models(),
        ["first", "middle", "last", "legacy"]
    );
}

#[test]
fn capture_rejects_sandbox_before_contacting_a_provider() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let router = StructurerRouter::new(RouterSection {
        enabled: true,
        provider: "openai".into(),
        base_url: format!("http://{}/v1", listener.local_addr().unwrap()),
        ..Default::default()
    });
    let error = vault
        .append_capture_with_router(
            &router,
            "what-if/test",
            keystave_core::StructuringContext {
                case_id: "example".into(),
                section_heading: None,
                raw_text: "Hypothetical".into(),
            },
            Some("sources/sample.md"),
            "2026-01-01",
            "test",
        )
        .unwrap_err();
    assert!(error.to_string().contains("main"));
    assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    assert!(!tmp.path().join(".keystave/cases/example.md").exists());
}

#[test]
fn structured_capture_requires_explicit_loopback_http_and_a_compatible_provider() {
    let supports = |provider: &str, url: &str| {
        StructurerRouter::supports_endpoint(&RouterSection {
            enabled: true,
            provider: provider.into(),
            base_url: url.into(),
            ..Default::default()
        })
    };
    for (provider, url) in [
        ("ollama", "http://127.0.0.1:11434/v1"),
        ("openai", "http://localhost:8080/v1/chat/completions"),
        ("openai-compatible", "http://[::1]:1234/v1/"),
        ("lmstudio", "http://127.0.0.2:1234"),
    ] {
        assert!(supports(provider, url), "{url}");
    }
    for url in [
        "https://127.0.0.1:11434/v1",
        "http://192.0.2.1:11434/v1",
        "http://[2001:db8::1]:11434/v1",
        "http://localhost.example:11434/v1",
        "http://127.0.0.1.example:11434/v1",
        "http://localhost@127.0.0.1:11434/v1",
        "http://localhost/v1",
        "http://[::1]/v1",
        "http://127.0.0.1:0/v1",
        "http://localhost:65536/v1",
        "http://127.0.0.1:11434/v1?query",
        "http://localhost:11434/v1#fragment",
        "http://localhost:11434/v1\\test",
        "http://127.0.0.1:11434/v1\r\nheader",
    ] {
        assert!(!supports("ollama", url), "{url}");
    }
}

#[test]
fn incompatible_local_providers_never_receive_capture_requests() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    for provider in ["unsupported-provider", "embedded-pi", "unknown"] {
        vault
            .set_project_router_override(RouterSection {
                enabled: true,
                provider: provider.into(),
                base_url: format!("http://{}/v1", listener.local_addr().unwrap()),
                ..Default::default()
            })
            .unwrap();
        vault
            .submit_natural_language_dump("capture", None, "local only", "2026-01-03", "test")
            .unwrap();
        assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    }
}

#[test]
fn credentials_do_not_enable_a_provider_and_local_models_can_run_keyless() {
    let mut cfg = RouterSection {
        api_key_env: "PATH".into(),
        model: "local-model".into(),
        ..Default::default()
    };
    assert!(!cfg.is_configured());
    assert!(cfg.api_key_for_request().is_err());
    cfg.enabled = true;
    assert!(cfg.api_key_for_request().unwrap().is_some());
    cfg.api_key = "stored-key".into();
    assert_eq!(
        cfg.api_key_for_request().unwrap().as_deref(),
        Some("stored-key")
    );
    cfg.api_key.clear();
    cfg.api_key_env.clear();
    assert!(cfg.is_configured());
    assert!(cfg.api_key_for_request().unwrap().is_none());
}

#[test]
fn disabled_captures_stay_offline_even_with_an_endpoint_and_credentials() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    vault
        .set_project_router_override(RouterSection {
            override_global: true,
            enabled: false,
            base_url: format!("http://{}/v1", listener.local_addr().unwrap()),
            api_key_env: "PATH".into(),
            ..Default::default()
        })
        .unwrap();

    vault
        .submit_natural_language_dump("capture", None, "keep private", "2026-01-03", "test")
        .unwrap();
    // The HTTP client is synchronous. A fallback after a failed HTTP exchange
    // would still leave a connection queued even if the files looked right.
    assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    vault
        .extract_source_into_case(
            "capture",
            None,
            "decide offline",
            "sources/note.md#L1",
            "2026-01-04",
            "test",
        )
        .unwrap();
    assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    let saved = fs::read_to_string(tmp.path().join(".keystave/cases/capture.md")).unwrap();
    assert!(saved.contains("keep private") && saved.contains("decide offline"));
    assert!(saved.contains("@source: sources/note.md#L1"));
}

#[test]
fn changed_source_after_selection_blocks_the_commit() {
    let temp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(temp.path()).unwrap();
    let router = StructurerRouter::new(RouterSection::default());
    for current in [None, Some("new")] {
        if let Some(text) = current {
            fs::write(temp.path().join("sample.md"), text).unwrap();
        }
        let result = vault.append_checked_capture(
            &router,
            "main",
            keystave_core::StructuringContext {
                case_id: "example".into(),
                section_heading: None,
                raw_text: "old".into(),
            },
            Some("sources/sample.md#L1"),
            "2026-01-01",
            "test",
            Some(("sources/sample.md", "old")),
        );
        assert!(result.unwrap_err().to_string().contains("Source changed"));
        assert!(!temp.path().join(".keystave/cases/example.md").exists());
        assert!(vault.overview().unwrap().recent_mutations.is_empty());
    }
}
