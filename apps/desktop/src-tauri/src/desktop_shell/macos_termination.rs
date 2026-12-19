//! Dock Quit and system requests send terminate: directly to NSApplication.
//! Tao reports those at applicationWillTerminate:, too late for a webview veto.
use super::{is_desktop_mounted, quit_after_save, spawn_shell_task, ShellState};
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{ffi, sel, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply as Reply};
use std::sync::{atomic::Ordering, OnceLock};
use tauri::{AppHandle, Manager, Runtime};

// AppKit has exactly one application delegate for the lifetime of this process.
static APP: OnceLock<AppHandle> = OnceLock::new();

pub(super) fn can_terminate<R: Runtime>(app: &AppHandle<R>, queue_quit: impl FnOnce()) -> bool {
    if app.state::<ShellState>().allow_exit.load(Ordering::Acquire) || !is_desktop_mounted(app) {
        return true;
    }
    // Return to the normal event loop so WebKit can process the final IPC save.
    // The checked quit will request exit itself only after a matching ACK.
    queue_quit();
    false
}

extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: &NSApplication) -> Reply {
    let Some(app) = APP.get() else {
        return Reply::TerminateCancel;
    };
    if can_terminate(app, || {
        spawn_shell_task(app.clone(), |app| quit_after_save(app, 0))
    }) {
        Reply::TerminateNow
    } else {
        Reply::TerminateCancel
    }
}

fn add_termination_handler(class: &AnyClass) -> bool {
    let selector = sel!(applicationShouldTerminate:);
    if class.instance_method(selector).is_some() {
        return false;
    }
    type Handler = extern "C-unwind" fn(&AnyObject, Sel, &NSApplication) -> Reply;
    // SAFETY: AppKit's delegate signature is NSUInteger (id, SEL, NSApplication*).
    // On both supported macOS architectures NSUInteger is 64-bit. The Objective-C
    // runtime requires an erased IMP. Only add a missing method, never replace one.
    unsafe {
        ffi::class_addMethod(
            std::ptr::from_ref(class).cast_mut(),
            selector,
            std::mem::transmute::<Handler, Imp>(should_terminate),
            c"Q@:@".as_ptr(),
        )
        .as_bool()
    }
}

pub(super) fn install(app: &AppHandle) -> anyhow::Result<()> {
    let mtm = MainThreadMarker::new()
        .ok_or_else(|| anyhow::anyhow!("AppKit requires the main thread"))?;
    let native = NSApplication::sharedApplication(mtm);
    let delegate = native
        .delegate()
        .ok_or_else(|| anyhow::anyhow!("No application delegate"))?;
    let object: &AnyObject = (*delegate).as_ref();
    anyhow::ensure!(
        APP.set(app.clone()).is_ok() && add_termination_handler(object.class()),
        "Could not install the macOS document save guard"
    );
    // Refresh AppKit's cache of optional delegate methods. Tao retains the
    // same delegate and continues handling its other application callbacks.
    native.setDelegate(None);
    native.setDelegate(Some(&delegate));
    Ok(())
}

#[test]
fn registers_the_appkit_selector_once_without_swizzling() {
    use objc2::{class, runtime::ClassBuilder};
    let class = ClassBuilder::new(c"KeystaveTestAppDelegate", class!(NSObject))
        .unwrap()
        .register();
    assert!(add_termination_handler(class));
    assert!(!add_termination_handler(class));
    assert!(class
        .instance_method(sel!(applicationShouldTerminate:))
        .is_some());
}
