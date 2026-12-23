use windows::Win32::Foundation::ERROR_NOT_FOUND;
use windows::Win32::Security::Credentials::{
    CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW,
    CredDeleteW, CredFree, CredReadW, CredWriteW,
};
use windows::core::{PCWSTR, PWSTR};

const TARGET: &str = "ErAudio Desktop Google";

fn target(name: &str) -> Vec<u16> {
    name.encode_utf16().chain(Some(0)).collect()
}

fn not_found(error: &windows::core::Error) -> bool {
    error.code() == ERROR_NOT_FOUND.to_hresult()
}

pub fn write(token: &str) -> Result<(), String> {
    write_target(TARGET, token)
}

fn write_target(name: &str, token: &str) -> Result<(), String> {
    if token.is_empty() || token.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
        return Err("The Google sign-in credential cannot be saved on this computer.".into());
    }
    let mut target = target(name);
    let mut bytes = token.as_bytes().to_vec();
    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: PWSTR(target.as_mut_ptr()),
        CredentialBlobSize: bytes.len() as u32,
        CredentialBlob: bytes.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    unsafe { CredWriteW(&credential, 0) }.map_err(|error| {
        format!("Could not save Google sign-in in Windows Credential Manager: {error}")
    })
}

pub fn read() -> Result<Option<String>, String> {
    read_target(TARGET)
}

fn read_target(name: &str) -> Result<Option<String>, String> {
    let target = target(name);
    let mut credential = std::ptr::null_mut();
    if let Err(error) = unsafe {
        CredReadW(
            PCWSTR(target.as_ptr()),
            CRED_TYPE_GENERIC,
            None,
            &mut credential,
        )
    } {
        return if not_found(&error) {
            Ok(None)
        } else {
            Err(format!("Could not read the saved Google sign-in: {error}"))
        };
    }
    let result = unsafe {
        let value = &*credential;
        if value.CredentialBlob.is_null()
            || value.CredentialBlobSize == 0
            || value.CredentialBlobSize > CRED_MAX_CREDENTIAL_BLOB_SIZE
        {
            Err("The saved Google sign-in is invalid.".into())
        } else {
            let bytes =
                std::slice::from_raw_parts(value.CredentialBlob, value.CredentialBlobSize as usize);
            String::from_utf8(bytes.to_vec())
                .map(Some)
                .map_err(|_| "The saved Google sign-in is invalid.".into())
        }
    };
    unsafe { CredFree(credential.cast()) };
    result
}

pub fn delete() -> Result<(), String> {
    delete_target(TARGET)
}

fn delete_target(name: &str) -> Result<(), String> {
    let target = target(name);
    match unsafe { CredDeleteW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None) } {
        Ok(()) => Ok(()),
        Err(error) if not_found(&error) => Ok(()),
        Err(error) => Err(format!(
            "Could not remove the saved Google sign-in: {error}"
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestTarget(String);

    impl Drop for TestTarget {
        fn drop(&mut self) {
            if let Err(error) = delete_target(&self.0) {
                eprintln!("Could not remove the temporary credential test entry: {error}");
            }
        }
    }

    #[test]
    fn windows_credential_manager_saves_and_removes_only_the_named_entry() {
        let name = format!(
            "ErAudio credential test {}",
            oauth2::CsrfToken::new_random().secret()
        );
        assert!(read_target(&name).unwrap().is_none());
        let target = TestTarget(name);
        write_target(&target.0, "test-refresh-token").unwrap();
        assert_eq!(
            read_target(&target.0).unwrap().as_deref(),
            Some("test-refresh-token")
        );
        delete_target(&target.0).unwrap();
        assert!(read_target(&target.0).unwrap().is_none());
    }
}
