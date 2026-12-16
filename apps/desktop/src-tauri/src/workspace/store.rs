//! All children are opened relative to a pinned directory. No caller supplies a path.
use std::{
    fs::File,
    io::{self, Read},
    path::Path,
};

pub const LIMIT: usize = 2_000_000;
pub type Result<T> = std::result::Result<T, &'static str>;
fn io_error(e: io::Error) -> &'static str {
    if e.kind() == io::ErrorKind::NotFound {
        "MISSING"
    } else {
        "UNREADABLE"
    }
}
fn component(name: &str) -> Result<()> {
    if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\', ':', '\0']) {
        Err("INVALID_ID")
    } else {
        Ok(())
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::{
        fs::OpenOptions,
        os::windows::fs::{MetadataExt, OpenOptionsExt},
        path::PathBuf,
    };
    pub struct Dir {
        path: PathBuf,
        _pin: File,
    }
    fn open(path: &Path, directory: bool) -> Result<File> {
        // Directories stay pinned until traversal finishes. A file handle remains bound to
        // its original contents even when the writer atomically replaces its directory entry.
        let file = OpenOptions::new()
            .read(true)
            .share_mode(if directory { 1 } else { 1 | 2 | 4 })
            .custom_flags(0x00200000 | if directory { 0x02000000 } else { 0 })
            .open(path)
            .map_err(io_error)?;
        let m = file.metadata().map_err(io_error)?;
        if m.file_attributes() & 0x400 != 0
            || (directory && !m.is_dir())
            || (!directory && !m.is_file())
        {
            return Err("UNSAFE_ENTRY");
        }
        Ok(file)
    }
    impl Dir {
        pub fn anchor(path: &Path) -> Result<Self> {
            Ok(Self {
                _pin: open(path, true)?,
                path: path.into(),
            })
        }
        pub fn dir(&self, name: &str) -> Result<Self> {
            component(name)?;
            Self::anchor(&self.path.join(name))
        }
        pub fn file(&self, name: &str) -> Result<File> {
            component(name)?;
            open(&self.path.join(name), false)
        }
        pub fn names(&self) -> Result<Vec<String>> {
            let mut names = Vec::new();
            for entry in self.path.read_dir().map_err(io_error)? {
                if names.len() >= 4096 {
                    return Err("ENTRY_LIMIT");
                }
                names.push(
                    entry
                        .map_err(io_error)?
                        .file_name()
                        .to_string_lossy()
                        .into_owned(),
                );
            }
            Ok(names)
        }
    }
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::{
        ffi::{CStr, CString},
        fs::OpenOptions,
        os::{
            fd::{AsRawFd, FromRawFd, IntoRawFd},
            unix::fs::OpenOptionsExt,
        },
    };
    pub struct Dir(File);
    #[cfg(any(target_os = "linux", target_os = "android"))]
    fn errno() -> *mut libc::c_int {
        unsafe { libc::__errno_location() }
    }
    #[cfg(target_vendor = "apple")]
    fn errno() -> *mut libc::c_int {
        unsafe { libc::__error() }
    }
    impl Dir {
        pub fn anchor(path: &Path) -> Result<Self> {
            OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
                .open(path)
                .map(Self)
                .map_err(io_error)
        }
        fn child(&self, name: &str, flags: i32) -> Result<File> {
            component(name)?;
            let name = CString::new(name).map_err(|_| "INVALID_ID")?;
            let fd = unsafe {
                libc::openat(
                    self.0.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_RDONLY | libc::O_CLOEXEC | libc::O_NOFOLLOW | flags,
                )
            };
            if fd < 0 {
                Err(io_error(io::Error::last_os_error()))
            } else {
                Ok(unsafe { File::from_raw_fd(fd) })
            }
        }
        pub fn dir(&self, name: &str) -> Result<Self> {
            self.child(name, libc::O_DIRECTORY).map(Self)
        }
        pub fn file(&self, name: &str) -> Result<File> {
            let f = self.child(name, libc::O_NONBLOCK)?;
            if !f.metadata().map_err(io_error)?.is_file() {
                return Err("UNSAFE_ENTRY");
            }
            Ok(f)
        }
        pub fn names(&self) -> Result<Vec<String>> {
            let fd = self.0.try_clone().map_err(io_error)?.into_raw_fd();
            let stream = unsafe { libc::fdopendir(fd) };
            if stream.is_null() {
                unsafe { libc::close(fd) };
                return Err("UNREADABLE");
            }
            let mut names = Vec::new();
            let mut failed = false;
            loop {
                // readdir returns NULL both at the end and on error; only errno tells them apart.
                unsafe { *errno() = 0 };
                let e = unsafe { libc::readdir(stream) };
                if e.is_null() {
                    failed = unsafe { *errno() } != 0;
                    break;
                }
                let s = unsafe { CStr::from_ptr((*e).d_name.as_ptr()) }.to_string_lossy();
                if s != "." && s != ".." {
                    names.push(s.into_owned());
                }
                if names.len() > 4096 {
                    break;
                }
            }
            unsafe { libc::closedir(stream) };
            if failed {
                Err("UNREADABLE")
            } else if names.len() > 4096 {
                Err("ENTRY_LIMIT")
            } else {
                Ok(names)
            }
        }
    }
}
pub use platform::Dir;

pub fn content(dir: &Dir, name: &str) -> Result<String> {
    let f = dir.file(name)?;
    if f.metadata().map_err(io_error)?.len() > LIMIT as u64 {
        return Err("SIZE_LIMIT");
    }
    let mut bytes = Vec::new();
    f.take(LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(io_error)?;
    if bytes.len() > LIMIT {
        return Err("SIZE_LIMIT");
    }
    if bytes.contains(&0) {
        return Err("INVALID_TEXT");
    }
    String::from_utf8(bytes).map_err(|_| "INVALID_TEXT")
}
