use std::os::windows::ffi::OsStrExt;
use windows::Win32::Storage::EnhancedStorage::PKEY_Title;
use windows::Win32::System::Com::StructuredStorage::{
    PROPVAR_CHANGE_FLAGS, PROPVARIANT, PropVariantChangeType,
};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
use windows::Win32::System::Variant::VT_LPWSTR;
use windows::Win32::UI::Shell::Common::{IObjectArray, IObjectCollection};
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{
    DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW,
    SetCurrentProcessExplicitAppUserModelID, ShellLink,
};
use windows::core::{HSTRING, Interface, PCWSTR};

pub const CHECK_ARGUMENT: &str = "--check-for-updates";

pub fn requested(args: impl IntoIterator<Item = impl AsRef<str>>) -> bool {
    args.into_iter()
        .skip(1)
        .any(|arg| arg.as_ref() == CHECK_ARGUMENT)
}

#[cfg_attr(debug_assertions, allow(dead_code))]
pub fn register(app_id: &str) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let executable: Vec<u16> = exe.as_os_str().encode_wide().chain(Some(0)).collect();
    let app_id: Vec<u16> = app_id.encode_utf16().chain(Some(0)).collect();
    // The main thread has already initialized COM as a single-threaded apartment.
    let result = unsafe {
        (|| -> windows::core::Result<()> {
            SetCurrentProcessExplicitAppUserModelID(PCWSTR(app_id.as_ptr()))?;
            let list: ICustomDestinationList =
                CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER)?;
            list.SetAppID(PCWSTR(app_id.as_ptr()))?;
            let mut slots = 0;
            let _: IObjectArray = list.BeginList(&mut slots)?;
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(PCWSTR(executable.as_ptr()))?;
            link.SetArguments(&HSTRING::from(CHECK_ARGUMENT))?;
            link.SetIconLocation(PCWSTR(executable.as_ptr()), 0)?;
            let properties: IPropertyStore = link.cast()?;
            let title = PROPVARIANT::from("Check for updates");
            let mut title_string = PROPVARIANT::default();
            PropVariantChangeType(
                &mut title_string,
                &title,
                PROPVAR_CHANGE_FLAGS(0),
                VT_LPWSTR,
            )?;
            properties.SetValue(&PKEY_Title, &title_string)?;
            properties.Commit()?;
            let tasks: IObjectCollection =
                CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)?;
            tasks.AddObject(&link)?;
            list.AddUserTasks(&tasks)?;
            list.CommitList()?;
            Ok(())
        })()
    };
    result.map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_dedicated_argument_requests_a_check() {
        assert!(requested(["eraudio.exe", CHECK_ARGUMENT]));
        assert!(!requested(["eraudio.exe"]));
        assert!(!requested([CHECK_ARGUMENT]));
        assert!(!requested(["eraudio.exe", "--check-for-updates-extra"]));
    }
}
