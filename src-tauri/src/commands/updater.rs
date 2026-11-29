//! 更新渠道检测：区分 NSIS 安装版与便携版。
//!
//! 判断依据：当前 exe 所在目录是否与卸载注册表项里的 `InstallLocation` 一致。
//! 读注册表失败、或找不到匹配项时按便携版处理（只打开发布页，绝不执行安装）。

use std::path::Path;

/// 返回 "installed" | "portable" | "unsupported"。
#[tauri::command]
pub fn get_update_channel() -> Result<String, String> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().map_err(|e| format!("无法获取程序路径: {e}"))?;
        let dir = exe
            .parent()
            .ok_or_else(|| "无法获取程序所在目录".to_string())?;
        Ok(if is_installed_dir(dir) {
            "installed"
        } else {
            "portable"
        }
        .to_string())
    }
    #[cfg(not(windows))]
    {
        Ok("unsupported".to_string())
    }
}

/// DisplayName 等于 "GitHub Star Manager"，或为 "GitHub Star Manager <版本号>"。
pub(crate) fn display_name_matches(display_name: &str) -> bool {
    const PRODUCT: &str = "GitHub Star Manager";
    let name = display_name.trim();
    if name == PRODUCT {
        return true;
    }
    match name.strip_prefix("GitHub Star Manager ") {
        Some(rest) => rest
            .chars()
            .next()
            .is_some_and(|first| first.is_ascii_digit()),
        None => false,
    }
}

/// 路径规范化：去空白/包裹引号、统一分隔符、去尾部分隔符、转小写。
pub(crate) fn normalize_location(raw: &str) -> String {
    let trimmed = raw.trim();
    let unquoted = if trimmed.len() >= 2
        && trimmed.starts_with('"')
        && trimmed.ends_with('"')
    {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    };
    unquoted
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

/// UninstallString 是否指向 NSIS 的 uninstall.exe（MSI 指向 MsiExec.exe）。
pub(crate) fn uninstall_command_is_nsis(uninstall_string: &str) -> bool {
    let raw = uninstall_string.trim();
    let path = if let Some(rest) = raw.strip_prefix('"') {
        match rest.find('"') {
            Some(end) => &rest[..end],
            None => rest,
        }
    } else {
        raw.split_whitespace().next().unwrap_or("")
    };
    path.to_ascii_lowercase().ends_with("uninstall.exe")
}

/// 单条卸载注册表项是否对应“当前 exe 目录下的 NSIS 安装版”。
/// 历史 MSI 条目（`WindowsInstaller=1` 或 UninstallString 为 MsiExec）必须排除，
/// 否则会把 MSI 用户误判成安装版，更新时另装一份 NSIS 到默认目录。
pub(crate) fn entry_matches(
    display_name: &str,
    install_location: &str,
    uninstall_string: &str,
    windows_installer: Option<u32>,
    current_dir: &str,
) -> bool {
    display_name_matches(display_name)
        && windows_installer != Some(1)
        && uninstall_command_is_nsis(uninstall_string)
        && !install_location.trim().is_empty()
        && normalize_location(install_location) == current_dir
}

#[cfg(windows)]
fn is_installed_dir(exe_dir: &Path) -> bool {
    use winreg::enums::{
        HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY,
    };
    use winreg::RegKey;

    const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";

    let current = normalize_location(&exe_dir.to_string_lossy());
    if current.is_empty() {
        return false;
    }

    let roots = [
        RegKey::predef(HKEY_CURRENT_USER),
        RegKey::predef(HKEY_LOCAL_MACHINE),
    ];

    for root in roots.iter() {
        // 32 位安装写 Wow6432Node，两种视图都查；任一视图打开失败就跳过
        for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
            let Ok(uninstall) = root.open_subkey_with_flags(UNINSTALL_KEY, KEY_READ | view) else {
                continue;
            };
            for subkey in uninstall.enum_keys().flatten() {
                let Ok(key) = uninstall.open_subkey_with_flags(&subkey, KEY_READ | view) else {
                    continue;
                };
                let display_name: String = match key.get_value("DisplayName") {
                    Ok(value) => value,
                    Err(_) => continue,
                };
                let install_location: String = match key.get_value("InstallLocation") {
                    Ok(value) => value,
                    Err(_) => continue,
                };
                let uninstall_string: String =
                    key.get_value("UninstallString").unwrap_or_default();
                let windows_installer: Option<u32> = key.get_value("WindowsInstaller").ok();
                if entry_matches(
                    &display_name,
                    &install_location,
                    &uninstall_string,
                    windows_installer,
                    &current,
                ) {
                    return true;
                }
            }
        }
    }

    false
}

#[cfg(test)]
mod tests {
    #[test]
    fn display_name_matches_product() {
        assert!(super::display_name_matches("GitHub Star Manager"));
        assert!(super::display_name_matches("GitHub Star Manager 1.0.0"));
        assert!(!super::display_name_matches("GitHub Star Manager Beta"));
        assert!(!super::display_name_matches(""));
    }

    #[test]
    fn quote_and_slash_normalization() {
        assert_eq!(
            super::normalize_location("  \"C:\\Apps\\GSM\\\"  "),
            "c:\\apps\\gsm"
        );
        assert_eq!(super::normalize_location("C:/Apps/GSM"), "c:\\apps\\gsm");
        assert_eq!(super::normalize_location(""), "");
    }

    #[test]
    fn nsis_uninstall_command_recognition() {
        assert!(super::uninstall_command_is_nsis(
            "\"C:\\\\Apps\\\\GSM\\\\uninstall.exe\""
        ));
        assert!(super::uninstall_command_is_nsis(
            "C:/Apps/GSM/Uninstall.exe"
        ));
        assert!(!super::uninstall_command_is_nsis("MsiExec.exe /X{1234-5678}"));
        assert!(!super::uninstall_command_is_nsis(""));
    }

    #[test]
    fn msi_entry_is_rejected() {
        let current = super::normalize_location("C:\\\\Apps\\\\GSM");
        // 正常 NSIS 条目：目录一致 + uninstall.exe
        assert!(super::entry_matches(
            "GitHub Star Manager",
            "\"C:\\\\Apps\\\\GSM\"",
            "\"C:\\\\Apps\\\\GSM\\\\uninstall.exe\"",
            None,
            &current,
        ));
        // 历史 MSI 条目：目录同样一致，但 UninstallString 是 MsiExec
        assert!(!super::entry_matches(
            "GitHub Star Manager",
            "C:\\\\Apps\\\\GSM",
            "MsiExec.exe /X{1234-5678}",
            Some(1),
            &current,
        ));
        // 目录不一致
        assert!(!super::entry_matches(
            "GitHub Star Manager",
            "C:\\\\Other",
            "\"C:\\\\Other\\\\uninstall.exe\"",
            None,
            &current,
        ));
    }
}
