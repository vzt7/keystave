//! Run once per release. Ordinary builds never fetch the model catalog.
use anyhow::Result;
use keystave_model_catalog::{download, Snapshot};
use std::{fs, path::Path};

fn main() -> Result<()> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("models.json.gz");
    let snapshot = match download() {
        Ok(snapshot) => snapshot,
        Err(err) => {
            // An upstream outage must not block an app release or reset the seed's age.
            Snapshot::decode(&fs::read(&path)?)?;
            eprintln!(
                "::warning::Keeping the existing model catalog after a failed refresh: {err}"
            );
            return Ok(());
        }
    };
    let bytes = snapshot.encode()?;
    let verified = Snapshot::decode(&bytes)?;
    println!(
        "{} providers, {} bytes",
        verified.providers.len(),
        bytes.len()
    );
    fs::write(path, bytes)?;
    Ok(())
}
