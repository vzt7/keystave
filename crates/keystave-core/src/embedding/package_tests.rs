use super::*;
use crate::{embedding::Download, fixtures::e5_package, semantic::test_semantic_connection};
use std::io::{Seek, SeekFrom};

#[test]
fn missing_or_old_consent_never_starts_a_download_or_creates_a_cache() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let download = Download::default();
    let absent = || {
        assert_eq!(local_model_state(&home), "missing");
        assert!(!local_model_download_allowed(&home));
        download.advance(&home, false);
        assert_eq!(download.status(), Some("missing"));
        download.retry();
        download.advance(&home, true);
        assert_eq!(download.status(), Some("missing"));
        assert!(!test_semantic_connection(&home, None, None, None).ok);
        assert!(download_local_model(&home, &AtomicBool::new(false)).is_err());
        assert!(!home.join("models").exists());
    };
    absent();
    assert!(!home.exists());
    set_local_model_download_allowed(&home, true).unwrap();
    assert!(local_model_download_allowed(&home));
    assert_eq!(fs::read(home.join(CONSENT)).unwrap(), MODEL.as_bytes());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(home.metadata().unwrap().permissions().mode() & 0o777, 0o700);
    }
    fs::write(home.join(CONSENT), "minilm-l12-v2-w4a8-mean-v1").unwrap();
    absent();
    set_local_model_download_allowed(&home, true).unwrap();
    set_local_model_download_allowed(&home, false).unwrap();
    absent();

    let vault = tmp.path().join("project");
    drop(crate::Vault::init_bare(&vault).unwrap());
    fs::write(vault.join(CONSENT), MODEL).unwrap();
    assert!(!local_model_download_allowed(&vault));
    assert!(set_local_model_download_allowed(&vault, true).is_err());
    assert!(import_local_model(&vault, &tmp.path().join("model.zip")).is_err());
    assert!(!vault.join("models").exists());
}

#[test]
fn offline_install_verifies_before_publication_and_recovers_without_network_consent() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let package = e5_package(tmp.path());
    let download = Download::default();
    download.advance(&home, false);
    assert_eq!(download.status(), Some("missing"));
    let stop = AtomicBool::new(false);
    import_local_model(&home, &package).unwrap();
    assert_eq!(local_model_state(&home), "ready");
    download.advance(&home, false);
    assert_eq!(download.status(), None);
    assert!(!local_model_download_allowed(&home));
    let probe = test_semantic_connection(&home, None, None, None);
    assert!(probe.ok, "{}", probe.message);
    assert_eq!(probe.dims, 384);

    let dir = cache_directory(&home, false).unwrap();
    let norm = dir.join(NORMALIZATION.name);
    fs::write(&norm, vec![0; NORMALIZATION.bytes]).unwrap();
    assert!(cached_tokenizer(&home, &stop).is_err());
    assert!(!test_semantic_connection(&home, None, None, None).ok);
    assert_eq!(local_model_state(&home), "missing");
    download.advance(&home, true);
    assert_eq!(download.status(), Some("missing"));
    import_local_model(&home, &package).unwrap();
    download.advance(&home, false);
    assert_eq!(download.status(), None);
    assert!(cached(&home, &stop).is_ok());

    // Damage the final notice, after all three validated assets have been
    // staged. Even valid earlier members must not be published on failure.
    let before = stamp(&home);
    let offset = {
        let mut zip = zip::ZipArchive::new(File::open(&package).unwrap()).unwrap();
        let member = zip.by_name("ThirdPartyNotices.txt").unwrap();
        member.data_start().unwrap()
    };
    {
        let mut file = File::options().write(true).open(&package).unwrap();
        file.seek(SeekFrom::Start(offset)).unwrap();
        file.write_all(&[0xff; 16]).unwrap();
    }
    assert!(import_local_model(&home, &package).is_err());
    assert_eq!(stamp(&home), before);
    assert_eq!(local_model_state(&home), "ready");
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 3);
    let other = tmp.path().join("other");
    assert!(import_local_model(&other, &package).is_err());
    assert_eq!(local_model_state(&other), "missing");
    assert_eq!(
        fs::read_dir(cache_directory(&other, false).unwrap())
            .unwrap()
            .count(),
        0
    );
}

#[test]
fn packages_with_unexpected_entries_or_sizes_do_not_write_assets() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let path = tmp.path().join("bad.zip");
    let check = || {
        assert!(import_local_model(&home, &path).is_err());
        assert_eq!(local_model_state(&home), "missing");
        assert!(!home.join("models").join("out").exists());
        assert_eq!(
            fs::read_dir(cache_directory(&home, false).unwrap())
                .unwrap()
                .count(),
            0
        );
    };
    fs::write(&path, b"truncated").unwrap();
    check();
    File::create(&path)
        .unwrap()
        .set_len(65 * 1024 * 1024)
        .unwrap();
    check();
    for name in ["../out", "nested/normalizer.bin", "normalizer.bin"] {
        let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
        for member in [
            name,
            "unigram.bin",
            "e5-small.ort",
            "NOTICE",
            "LICENSE-MIT",
            "LICENSE-ORT",
            "ThirdPartyNotices.txt",
        ] {
            zip.start_file(
                member,
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
            // Exact normalizer length but wrong bytes and correct ZIP CRC.
            zip.write_all(&vec![0; NORMALIZATION.bytes]).unwrap();
        }
        zip.finish().unwrap();
        check();
    }
}

#[test]
fn cancellation_while_waiting_for_another_installer_never_downloads() {
    let home = tempfile::tempdir().unwrap();
    set_local_model_download_allowed(home.path(), true).unwrap();
    let stop = AtomicBool::new(false);
    let _lock = acquire(home.path(), &stop).unwrap();
    std::thread::scope(|s| {
        let waiter = s.spawn(|| download_local_model(home.path(), &stop));
        std::thread::sleep(Duration::from_millis(75));
        stop.store(true, Ordering::Release);
        assert!(waiter.join().unwrap().is_err());
    });
    assert_eq!(local_model_state(home.path()), "missing");
}

#[cfg(unix)]
#[test]
fn linked_directories_and_files_are_never_followed_or_replaced() {
    use std::os::unix::fs::symlink;
    let home = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let models = home.path().join("models");
    let marker = home.path().join(CONSENT);
    let stop = AtomicBool::new(false);
    symlink(outside.path().join("marker"), &marker).unwrap();
    assert!(set_local_model_download_allowed(home.path(), true).is_err());
    assert!(!local_model_download_allowed(home.path()));
    fs::remove_file(marker).unwrap();
    set_local_model_download_allowed(home.path(), true).unwrap();
    symlink(outside.path(), &models).unwrap();
    assert!(download_local_model(home.path(), &stop).is_err());
    fs::remove_file(&models).unwrap();
    let dir = cache_directory(home.path(), true).unwrap();
    let asset = dir.join(WEIGHTS.name);
    symlink(outside.path().join("file"), &asset).unwrap();
    assert!(download_local_model(home.path(), &stop).is_err());
    assert!(asset.is_symlink());
    assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
}
