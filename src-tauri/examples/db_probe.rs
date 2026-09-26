// Probe: does the exact setup query hang against the real DB?
use rusqlite::Connection;

fn main() {
    let db = std::env::var("APPDATA").unwrap()
        + r"\com.openllm.studio\openllm_studio.db";
    println!("opening {}", db);
    let conn = Connection::open(&db).expect("open failed");
    println!("opened; running query...");
    let start = std::time::Instant::now();
    let res: Result<Option<String>, _> = conn.query_row(
        "SELECT gpu_name, gpu_backend, vram_gb, ram_gb, cpu_cores, disk_space_gb, is_shared_memory FROM hardware_info ORDER BY scanned_at DESC LIMIT 1",
        [],
        |row| {
            let backend_str: String = row.get(1)?;
            let backend = match backend_str.as_str() {
                "nvidia" => Ok("NVIDIA"),
                "amd" => Ok("AMD"),
                "intel" => Ok("INTEL"),
                "apple_metal" => Ok("METAL"),
                _ => Ok("CPU"),
            };
            backend.map(|b| Some(b.to_string()))
        },
    );
    println!("query done in {:?} -> {:?}", start.elapsed(), res.err());
    println!("PROBE COMPLETE");
}
