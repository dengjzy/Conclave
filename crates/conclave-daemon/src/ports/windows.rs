use super::{Listener, ProcessIdentity, ProcessSnapshot};
use std::collections::HashMap;
use std::io;
use std::mem::size_of;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::ptr::null_mut;
use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_PARAMETER, ERROR_NO_MORE_FILES, FILETIME,
    HANDLE, INVALID_HANDLE_VALUE, NO_ERROR, SYSTEMTIME,
};
use windows_sys::Win32::NetworkManagement::IpHelper::{
    GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER,
};
use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, PROCESS_ACCESS_RIGHTS, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_TERMINATE, TerminateProcess,
};
use windows_sys::Win32::System::Time::FileTimeToSystemTime;

struct Handle(HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

impl Handle {
    fn process(pid: u32, access: PROCESS_ACCESS_RIGHTS) -> io::Result<Self> {
        let handle = unsafe { OpenProcess(access, 0, pid) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(handle))
    }

    fn started_at(&self) -> io::Result<String> {
        let mut created = FILETIME::default();
        let mut exited = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        let mut date = SYSTEMTIME::default();
        if unsafe { GetProcessTimes(self.0, &mut created, &mut exited, &mut kernel, &mut user) }
            == 0
            || unsafe { FileTimeToSystemTime(&created, &mut date) } == 0
        {
            return Err(io::Error::last_os_error());
        }
        // CIM exposes microseconds, which the previous backend formats with seven digits.
        let ticks = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
        Ok(format!(
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:07}Z",
            date.wYear,
            date.wMonth,
            date.wDay,
            date.wHour,
            date.wMinute,
            date.wSecond,
            ticks % 10_000_000 / 10 * 10,
        ))
    }
}

fn processes() -> io::Result<Vec<ProcessIdentity>> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let snapshot = Handle(snapshot);
    let mut row = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut next = unsafe { Process32FirstW(snapshot.0, &mut row) };
    let mut processes = Vec::new();
    while next != 0 {
        let pid = row.th32ProcessID;
        if let Ok(started_at) = Handle::process(pid, PROCESS_QUERY_LIMITED_INFORMATION)
            .and_then(|process| process.started_at())
        {
            let name = row
                .szExeFile
                .split(|value| *value == 0)
                .next()
                .unwrap_or_default();
            processes.push(ProcessIdentity {
                pid,
                parent_pid: row.th32ParentProcessID,
                started_at,
                command: String::from_utf16_lossy(name),
            });
        }
        next = unsafe { Process32NextW(snapshot.0, &mut row) };
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
        Ok(processes)
    } else {
        Err(error)
    }
}

fn listeners<T: Copy>(family: u16, listener: impl Fn(T) -> Listener) -> io::Result<Vec<Listener>> {
    let mut storage = Vec::<u32>::new();
    let mut bytes = 0;
    // The table can grow between measuring and filling the buffer.
    for _ in 0..5 {
        let result = unsafe {
            GetExtendedTcpTable(
                if storage.is_empty() {
                    null_mut()
                } else {
                    storage.as_mut_ptr().cast()
                },
                &mut bytes,
                0,
                u32::from(family),
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        match result {
            ERROR_INSUFFICIENT_BUFFER => {
                storage.resize((bytes as usize).div_ceil(size_of::<u32>()), 0)
            }
            NO_ERROR => {
                let count = storage.first().copied().unwrap_or_default() as usize;
                if count > storage.len().saturating_sub(1) * size_of::<u32>() / size_of::<T>() {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "truncated TCP table",
                    ));
                }
                // Both TCP owner table layouts start with a u32 entry count.
                let base = storage.as_ptr().wrapping_add(1).cast::<T>();
                return Ok((0..count)
                    .map(|index| listener(unsafe { base.add(index).read_unaligned() }))
                    .filter(|row| row.port > 0)
                    .collect());
            }
            error => return Err(io::Error::from_raw_os_error(error as i32)),
        }
    }
    Err(io::Error::from_raw_os_error(
        ERROR_INSUFFICIENT_BUFFER as i32,
    ))
}

fn ipv4_listener(row: MIB_TCPROW_OWNER_PID) -> Listener {
    Listener {
        pid: row.dwOwningPid,
        address: Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes()).to_string(),
        port: u16::from_be(row.dwLocalPort as u16),
    }
}

fn ipv6_listener(row: MIB_TCP6ROW_OWNER_PID) -> Listener {
    let mut address = Ipv6Addr::from(row.ucLocalAddr).to_string();
    if row.dwLocalScopeId != 0 {
        address.push_str(&format!("%{}", u32::from_be(row.dwLocalScopeId)));
    }
    Listener {
        pid: row.dwOwningPid,
        address,
        port: u16::from_be(row.dwLocalPort as u16),
    }
}

pub(super) fn snapshot() -> Result<ProcessSnapshot, String> {
    let mut rows = listeners(AF_INET, ipv4_listener).map_err(|error| error.to_string())?;
    rows.extend(listeners(AF_INET6, ipv6_listener).map_err(|error| error.to_string())?);
    Ok(ProcessSnapshot {
        processes: processes().map_err(|error| error.to_string())?,
        listeners: rows,
    })
}

pub(super) fn cwd(_: impl Iterator<Item = u32>) -> HashMap<u32, String> {
    HashMap::new()
}

pub(super) fn owners(_: impl Iterator<Item = u32>) -> HashMap<u32, String> {
    HashMap::new()
}

pub(super) fn stop(identity: &ProcessIdentity) -> Result<(), String> {
    let process = Handle::process(
        identity.pid,
        PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE,
    )
    .map_err(|error| {
        if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) {
            "port-process-changed".into()
        } else {
            error.to_string()
        }
    })?;
    // Check and terminate from the same process handle so PID reuse cannot retarget the stop.
    if process.started_at().map_err(|error| error.to_string())? != identity.started_at {
        return Err("port-process-changed".into());
    }
    if unsafe { TerminateProcess(process.0, 1) } == 0 {
        return Err(io::Error::last_os_error().to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ports::{PortSession, list, stop};

    #[test]
    fn decodes_network_byte_order_and_ipv6_scope() {
        let v4 = ipv4_listener(MIB_TCPROW_OWNER_PID {
            dwLocalAddr: u32::from_ne_bytes([127, 0, 0, 1]),
            dwLocalPort: u32::from(9000_u16.to_be()),
            dwOwningPid: 100,
            ..Default::default()
        });
        let v6 = ipv6_listener(MIB_TCP6ROW_OWNER_PID {
            ucLocalAddr: Ipv6Addr::LOCALHOST.octets(),
            dwLocalScopeId: 7_u32.to_be(),
            dwLocalPort: u32::from(9000_u16.to_be()),
            dwOwningPid: 100,
            ..Default::default()
        });
        assert_eq!(
            (v4.pid, v4.address.as_str(), v4.port),
            (100, "127.0.0.1", 9000)
        );
        assert_eq!((v6.pid, v6.address.as_str(), v6.port), (100, "::1%7", 9000));
    }

    #[test]
    fn lists_an_owned_tcp_listener_and_protects_its_process() {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let pid = std::process::id();
        let sessions = || {
            vec![PortSession {
                session_id: "native-test".into(),
                pid,
                can_stop_root: false,
            }]
        };
        let port = list(sessions)
            .unwrap()
            .into_iter()
            .find(|port| {
                port.reference.pid == u64::from(pid)
                    && port.reference.port == address.port()
                    && port.reference.address == "127.0.0.1"
            })
            .unwrap();
        assert_eq!(port.reference.session_id, "native-test");
        assert!(!port.can_stop);
        assert_eq!(
            stop(sessions, port.reference),
            Err("port-process-protected".into())
        );
    }
}
