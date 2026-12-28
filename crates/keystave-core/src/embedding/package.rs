//! Downloads and native offline imports share the same bounded ZIP reader.
//! Only pinned, verified assets are ever published. No archive member is
//! interpreted as a filesystem path, even when the package is user selected.
use super::{
    assets::{regular_file, FILES},
    MODEL,
};
use anyhow::{ensure, Result};
use std::{
    fs::File,
    io::{self, BufReader, Read, Seek, SeekFrom, Write},
    path::Path,
    time::Duration,
};
use zip::{
    read::{ArchiveOffset, Config},
    CompressionMethod, ZipArchive,
};

const RELEASE: &str = "https://github.com/vzt7/keystave/releases/download/";
const MAX_ZIP_BYTES: u64 = 64 * 1024 * 1024;
const NOTICES: [&str; 4] = [
    "NOTICE",
    "LICENSE-MIT",
    "LICENSE-ORT",
    "ThirdPartyNotices.txt",
];

fn request() -> Result<impl Read> {
    let name = format!("keystave-{MODEL}.zip");
    let url = format!("{RELEASE}{MODEL}/{name}");
    let config = ureq::Agent::config_builder()
        .https_only(true)
        .max_redirects(5)
        .timeout_global(Some(Duration::from_secs(600)))
        .timeout_resolve(Some(Duration::from_secs(10)))
        .timeout_connect(Some(Duration::from_secs(10)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_per_read(Some(Duration::from_secs(30)));
    // Only the debug T1 bridge can opt into the loopback test fixture.
    #[cfg(debug_assertions)]
    let (url, config) = if let (Some("agent_ipc_stdio"), Ok(origin)) = (
        std::env::current_exe()?
            .file_stem()
            .and_then(|s| s.to_str()),
        std::env::var("KEYSTAVE_TEST_MODEL_ORIGIN"),
    ) {
        let port = origin
            .strip_prefix("http://127.0.0.1:")
            .and_then(|s| s.strip_suffix('/'))
            .and_then(|s| s.parse::<u16>().ok())
            .filter(|&p| p != 0)
            .ok_or_else(|| anyhow::anyhow!("Expected a loopback model fixture"))?;
        (
            format!("http://127.0.0.1:{port}/{name}"),
            config.proxy(None).https_only(false).max_redirects(0),
        )
    } else {
        (url, config)
    };
    let agent: ureq::Agent = config.build().into();
    let reply = agent
        .get(url)
        .header("accept-encoding", "identity")
        .call()?;
    ensure!(reply.status().as_u16() == 200, "Unexpected model response");
    Ok(reply.into_body().into_reader())
}

pub(super) fn download(dir: &Path, check: impl Fn() -> Result<()>) -> Result<()> {
    check()?;
    let mut input = request()?;
    let mut tmp = tempfile::tempfile_in(dir)?;
    copy_checked(&mut input, MAX_ZIP_BYTES, &check, |chunk| {
        tmp.write_all(chunk)
    })?;
    install(tmp, dir, check)
}

fn copy_checked(
    input: &mut impl Read,
    limit: u64,
    check: &impl Fn() -> Result<()>,
    mut consume: impl FnMut(&[u8]) -> io::Result<()>,
) -> Result<u64> {
    let mut buf = [0; 64 * 1024];
    let mut total = 0u64;
    loop {
        let count = input.read(&mut buf)?;
        if count == 0 {
            break;
        }
        total += count as u64;
        ensure!(total <= limit, "E5 package exceeded the size limit");
        if total % (1024 * 1024) < count as u64 {
            check()?;
        }
        consume(&buf[..count])?;
    }
    check()?;
    Ok(total)
}

// The published format is a single ordinary ZIP32 with seven root files,
// no comment and no extensions. Cap the directory before allocating entries.
fn open(mut file: File) -> Result<ZipArchive<BufReader<File>>> {
    let len = file.metadata()?.len();
    ensure!((22..=MAX_ZIP_BYTES).contains(&len), "Invalid E5 ZIP size");
    let mut end = [0u8; 22];
    file.seek(SeekFrom::End(-22))?;
    file.read_exact(&mut end)?;
    let n = (FILES.len() + NOTICES.len()) as u8;
    let directory_size = u32::from_le_bytes(end[12..16].try_into()?) as u64;
    let offset = u32::from_le_bytes(end[16..20].try_into()?) as u64;
    ensure!(
        &end[..8] == b"PK\x05\x06\0\0\0\0"
            && end[8..12] == [n, 0, n, 0]
            && end[20..] == [0, 0]
            && directory_size <= 4096
            && offset + directory_size + 22 == len,
        "Expected the official E5 model ZIP"
    );
    let mut archive = ZipArchive::with_config(
        Config {
            archive_offset: ArchiveOffset::Known(0),
        },
        BufReader::new(file),
    )?;
    ensure!(
        archive.len() == n as usize && archive.central_directory_start() == offset,
        "Unexpected E5 ZIP directory"
    );
    archive.validate_header_consistency()?;
    Ok(archive)
}

pub(super) fn install(file: File, dir: &Path, check: impl Fn() -> Result<()>) -> Result<()> {
    check()?;
    let mut archive = open(file)?;
    let mut staged = Vec::with_capacity(FILES.len());
    for index in 0..archive.len() {
        let mut member = archive.by_index(index)?;
        ensure!(
            member.is_file() && member.compression() == CompressionMethod::Deflated,
            "Invalid E5 ZIP entry"
        );
        if NOTICES
            .iter()
            .any(|name| member.name_raw() == name.as_bytes())
        {
            let len = member.size();
            ensure!(
                (1..=1024 * 1024).contains(&len)
                    && copy_checked(&mut member, len, &check, |_| Ok(()))? == len,
                "Invalid E5 package notice"
            );
            continue;
        }
        let asset = FILES
            .iter()
            .find(|asset| member.name_raw() == asset.name.as_bytes())
            .ok_or_else(|| anyhow::anyhow!("Unexpected file in E5 package"))?;
        ensure!(
            member.size() == asset.bytes as u64,
            "Incorrect E5 asset size"
        );
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        let mut hasher = blake3::Hasher::new();
        let total = copy_checked(&mut member, asset.bytes as u64, &check, |chunk| {
            hasher.update(chunk);
            tmp.write_all(chunk)
        })?;
        ensure!(
            total == asset.bytes as u64 && hasher.finalize().to_hex().as_str() == asset.digest,
            "E5 asset verification failed for {}",
            asset.name
        );
        tmp.as_file().sync_all()?;
        staged.push((tmp, asset.name));
    }
    // Validate the entire archive before publishing even the first file.
    // Every replacement is byte-identical to any existing good asset.
    ensure!(staged.len() == FILES.len(), "Incomplete E5 package");
    check()?;
    for (tmp, name) in staged {
        let path = dir.join(name);
        regular_file(&path)?;
        tmp.persist(path)?;
    }
    Ok(())
}
