use std::collections::{HashMap, HashSet};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows::Win32::Foundation::{
    ERROR_NO_MORE_FILES, FILETIME, GetLastError, HANDLE, WAIT_TIMEOUT,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
    WaitForSingleObject,
};

pub struct ProcessTarget {
    id: u32,
    handle: OwnedHandle,
}

impl ProcessTarget {
    pub fn verified_descendant(id: u32, owner: u32) -> Result<Self, String> {
        if id == 0 || owner == 0 || id == owner {
            return Err("The WebView browser process is not a separate child process.".into());
        }
        let target = Self {
            id,
            handle: open_process(id)?,
        };
        target.ensure_running()?;
        let parents = process_parents()?;
        let mut current = id;
        let mut created = creation_time(&target.handle)?;
        let mut seen = HashSet::new();
        while current != owner {
            if !seen.insert(current) || seen.len() > 64 {
                return Err("The WebView process ancestry is invalid.".into());
            }
            let parent = *parents
                .get(&current)
                .ok_or("Could not verify the WebView process ancestry.")?;
            if parent == 0 || parent == current {
                return Err("The WebView process does not belong to this app.".into());
            }
            let handle = open_process(parent)?;
            ensure_running(&handle)?;
            let parent_created = creation_time(&handle)?;
            if parent_created > created {
                return Err("The WebView process ancestry changed.".into());
            }
            current = parent;
            created = parent_created;
        }
        target.ensure_running()?;
        Ok(target)
    }

    pub fn id(&self) -> u32 {
        self.id
    }

    pub fn ensure_running(&self) -> Result<(), String> {
        ensure_running(&self.handle)
    }
}

fn open_process(id: u32) -> Result<OwnedHandle, String> {
    let handle = unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            false,
            id,
        )
    }
    .map_err(|error| format!("Could not inspect the WebView process: {error}"))?;
    Ok(unsafe { OwnedHandle::from_raw_handle(handle.0) })
}

fn ensure_running(handle: &OwnedHandle) -> Result<(), String> {
    let status = unsafe { WaitForSingleObject(HANDLE(handle.as_raw_handle()), 0) };
    if status != WAIT_TIMEOUT {
        return Err("The WebView process is no longer running or cannot be checked.".into());
    }
    Ok(())
}

fn creation_time(handle: &OwnedHandle) -> Result<u64, String> {
    let mut created = FILETIME::default();
    let mut exited = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    unsafe {
        GetProcessTimes(
            HANDLE(handle.as_raw_handle()),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        )
    }
    .map_err(|error| format!("Could not check the WebView process lifetime: {error}"))?;
    Ok((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
}

fn process_parents() -> Result<HashMap<u32, u32>, String> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }
        .map_err(|error| format!("Could not inspect running processes: {error}"))?;
    let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot.0) };
    let raw = HANDLE(snapshot.as_raw_handle());
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    unsafe { Process32FirstW(raw, &mut entry) }
        .map_err(|error| format!("Could not read the process list: {error}"))?;
    let mut parents = HashMap::new();
    loop {
        parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
        if let Err(error) = unsafe { Process32NextW(raw, &mut entry) } {
            if unsafe { GetLastError() } != ERROR_NO_MORE_FILES {
                return Err(format!(
                    "Could not finish reading the process list: {error}"
                ));
            }
            break;
        }
    }
    Ok(parents)
}

#[cfg(test)]
mod tests {
    use super::ProcessTarget;
    use std::process::{Command, Stdio};

    #[test]
    fn validates_a_live_child_and_detects_its_exit() {
        let mut child = Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Sleep -Seconds 30",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let result = ProcessTarget::verified_descendant(child.id(), std::process::id());
        let _ = child.kill();
        let _ = child.wait();
        let target = result.unwrap();
        assert_eq!(target.id(), child.id());
        assert!(target.ensure_running().is_err());
    }

    #[test]
    fn rejects_the_host_and_unknown_processes() {
        let owner = std::process::id();
        assert!(ProcessTarget::verified_descendant(owner, owner).is_err());
        assert!(ProcessTarget::verified_descendant(0, owner).is_err());
        assert!(ProcessTarget::verified_descendant(u32::MAX, owner).is_err());
    }
}
