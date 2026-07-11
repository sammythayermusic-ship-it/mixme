// Tauri build script — generates platform-specific resources + macOS
// Info.plist and Windows .rc files, runs at compile time. Stays a one-liner
// because we don't have any custom build steps yet.

fn main() {
    tauri_build::build()
}
