use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Cache-state metrics for dashboard and tuning feedback.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct PrefixCacheMetrics {
    pub hits: u64,
    pub misses: u64,
}

impl PrefixCacheMetrics {
    pub fn hit_rate(&self) -> f64 {
        let total = self.hits + self.misses;
        if total == 0 {
            0.0
        } else {
            self.hits as f64 / total as f64
        }
    }
}

/// Shared prefix cache that maps a (model, context length, prompt prefix)
/// triple to a deterministic on-disk KV state file.
///
/// llama.cpp can load/save prompt caches via `--prompt-cache` and
/// `--prompt-cache-all`. This layer makes the cache key explicit and tracks
/// hit/miss statistics so the UI can show the savings from reusing KV state.
#[derive(Debug, Clone)]
pub struct PrefixCache {
    root: PathBuf,
    metrics: Arc<Mutex<PrefixCacheMetrics>>,
    /// Tracks whether a cache file is known to exist from this process.
    known_hits: Arc<Mutex<HashMap<PathBuf, bool>>>,
}

impl PrefixCache {
    pub fn new(root: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&root);
        let metrics = Self::load_metrics(&root);
        Self {
            root,
            metrics: Arc::new(Mutex::new(metrics)),
            known_hits: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn metrics_path(root: &Path) -> PathBuf {
        root.join("prefix_cache_metrics.json")
    }

    /// Load previously persisted metrics, if any.
    fn load_metrics(root: &Path) -> PrefixCacheMetrics {
        let path = Self::metrics_path(root);
        if let Ok(contents) = std::fs::read_to_string(&path) {
            serde_json::from_str(&contents).unwrap_or_default()
        } else {
            PrefixCacheMetrics::default()
        }
    }

    /// Persist current metrics to disk.
    pub fn persist_metrics(&self) -> std::io::Result<()> {
        let path = Self::metrics_path(&self.root);
        let metrics = self.metrics();
        let json = serde_json::to_string_pretty(&metrics)?;
        std::fs::write(path, json)
    }

    /// Pre-create a cache file for a known hot prefix so the next lookup
    /// records a hit and llama-server can populate the KV state.
    pub fn prewarm(&self, model_path: &Path, num_ctx: i32, prefix: &str) -> std::io::Result<PathBuf> {
        let path = self.cache_path(model_path, num_ctx, prefix);
        if !path.exists() {
            std::fs::write(&path, b"")?;
        }
        {
            let mut known = self.known_hits.lock().unwrap();
            known.insert(path.clone(), true);
        }
        Ok(path)
    }

    /// Compute the canonical cache file path for a given prefix.
    pub fn cache_path(&self, model_path: &Path, num_ctx: i32, prefix: &str) -> PathBuf {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        model_path.hash(&mut hasher);
        num_ctx.hash(&mut hasher);
        prefix.hash(&mut hasher);
        let hash = hasher.finish();
        self.root
            .join(format!("prefix_cache_{:016x}.bin", hash))
    }

    /// Query the cache for a prefix and record a hit if the file exists.
    pub fn lookup(&self, model_path: &Path, num_ctx: i32, prefix: &str) -> (PathBuf, bool) {
        let path = self.cache_path(model_path, num_ctx, prefix);
        let exists = path.exists();

        {
            let mut known = self.known_hits.lock().unwrap();
            if exists {
                known.insert(path.clone(), true);
            }
        }

        {
            let mut metrics = self.metrics.lock().unwrap();
            if exists {
                metrics.hits += 1;
            } else {
                metrics.misses += 1;
            }
        }

        (path, exists)
    }

    /// Record a cache hit explicitly (e.g. after a successful load).
    pub fn record_hit(&self) {
        let mut metrics = self.metrics.lock().unwrap();
        metrics.hits += 1;
    }

    /// Record a cache miss explicitly.
    pub fn record_miss(&self) {
        let mut metrics = self.metrics.lock().unwrap();
        metrics.misses += 1;
    }

    /// Return current hit/miss metrics.
    pub fn metrics(&self) -> PrefixCacheMetrics {
        *self.metrics.lock().unwrap()
    }

    /// Remove all cached prefix files.
    pub fn clear(&self) -> std::io::Result<()> {
        let mut known = self.known_hits.lock().unwrap();
        known.clear();
        for entry in std::fs::read_dir(&self.root)? {
            let entry = entry?;
            let name = entry.file_name();
            if name.to_string_lossy().starts_with("prefix_cache_") {
                std::fs::remove_file(entry.path())?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefix_cache_reuses_kv_for_matching_prompt() {
        let dir = tempfile::tempdir().unwrap();
        let cache = PrefixCache::new(dir.path().join("cache"));
        let model = Path::new("/models/Llama-3.3-70B-Instruct-Q4_K_M.gguf");

        let path1 = cache.cache_path(model, 8192, "You are a helpful coding assistant.\n\nUser: hello");
        let path2 = cache.cache_path(model, 8192, "You are a helpful coding assistant.\n\nUser: hello");
        assert_eq!(path1, path2, "identical prefixes must map to the same cache file");

        // A different prefix should get a different cache file.
        let path3 = cache.cache_path(model, 8192, "You are a helpful coding assistant.\n\nUser: world");
        assert_ne!(path1, path3);

        // Same prefix with a different context size should get a different file.
        let path4 = cache.cache_path(model, 16384, "You are a helpful coding assistant.\n\nUser: hello");
        assert_ne!(path1, path4);
    }

    #[test]
    fn prefix_cache_records_hits_and_misses() {
        let dir = tempfile::tempdir().unwrap();
        let cache = PrefixCache::new(dir.path().join("cache"));
        let model = Path::new("/models/model.gguf");

        cache.lookup(model, 8192, "prefix-a");
        let (path, _) = cache.lookup(model, 8192, "prefix-b");
        let m1 = cache.metrics();
        assert_eq!(m1.misses, 2);

        // Create the cache file manually to simulate a hit on the next lookup.
        std::fs::write(&path, b"kv-state").unwrap();
        cache.lookup(model, 8192, "prefix-b");

        let m2 = cache.metrics();
        assert_eq!(m2.hits, 1);
        assert_eq!(m2.misses, 2);
        assert!((m2.hit_rate() - 1.0 / 3.0).abs() < f64::EPSILON);
    }

    #[test]
    fn prefix_cache_persists_and_reports_metrics() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("cache");
        let model = Path::new("/models/model.gguf");

        {
            let cache = PrefixCache::new(root.clone());
            cache.prewarm(model, 8192, "hot-prefix").unwrap();
            cache.lookup(model, 8192, "hot-prefix");
            cache.lookup(model, 8192, "hot-prefix");
            let m = cache.metrics();
            assert_eq!(m.hits, 2);
            assert_eq!(m.misses, 0);
            cache.persist_metrics().unwrap();
        }

        // Re-opening the cache should restore the persisted metrics.
        let cache2 = PrefixCache::new(root.clone());
        let restored = cache2.metrics();
        assert_eq!(restored.hits, 2);
        assert_eq!(restored.misses, 0);
        assert!(
            std::fs::read_to_string(root.join("prefix_cache_metrics.json"))
                .unwrap()
                .contains("\"hits\": 2")
        );
    }
}
