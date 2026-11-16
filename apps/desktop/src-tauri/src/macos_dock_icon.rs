use std::ffi::c_void;

#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const i8) -> *mut c_void;
    fn sel_registerName(name: *const i8) -> *mut c_void;
    fn objc_msgSend();
}

type MsgIdNoArgs = unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void;
type MsgInitBytes = unsafe extern "C" fn(*mut c_void, *mut c_void, *const u8, usize) -> *mut c_void;
type MsgInitBytesEncoding =
    unsafe extern "C" fn(*mut c_void, *mut c_void, *const u8, usize, usize) -> *mut c_void;
type MsgInitId = unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> *mut c_void;
type MsgBoolNoArgs = unsafe extern "C" fn(*mut c_void, *mut c_void) -> u8;
type MsgVoidNoArgs = unsafe extern "C" fn(*mut c_void, *mut c_void);
type MsgVoidWithId = unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void);

const NS_UTF8_STRING_ENCODING: usize = 4;

unsafe fn alloc_retained_nsimage(icns_bytes: &[u8]) -> Option<*mut c_void> {
    let msg_id_no_args: MsgIdNoArgs = std::mem::transmute(objc_msgSend as *const ());
    let msg_init_bytes: MsgInitBytes = std::mem::transmute(objc_msgSend as *const ());
    let msg_init_id: MsgInitId = std::mem::transmute(objc_msgSend as *const ());
    let msg_bool_no_args: MsgBoolNoArgs = std::mem::transmute(objc_msgSend as *const ());
    let msg_void_no_args: MsgVoidNoArgs = std::mem::transmute(objc_msgSend as *const ());

    let ns_data_cls = objc_getClass(c"NSData".as_ptr());
    let ns_image_cls = objc_getClass(c"NSImage".as_ptr());
    if ns_data_cls.is_null() || ns_image_cls.is_null() {
        return None;
    }

    let sel_alloc = sel_registerName(c"alloc".as_ptr());
    let sel_release = sel_registerName(c"release".as_ptr());
    let sel_init_bytes = sel_registerName(c"initWithBytes:length:".as_ptr());
    let sel_init_data = sel_registerName(c"initWithData:".as_ptr());
    let sel_is_valid = sel_registerName(c"isValid".as_ptr());

    let data_alloc = msg_id_no_args(ns_data_cls, sel_alloc);
    if data_alloc.is_null() {
        return None;
    }
    let ns_data = msg_init_bytes(
        data_alloc,
        sel_init_bytes,
        icns_bytes.as_ptr(),
        icns_bytes.len(),
    );
    if ns_data.is_null() {
        return None;
    }

    let img_alloc = msg_id_no_args(ns_image_cls, sel_alloc);
    let ns_image = if img_alloc.is_null() {
        std::ptr::null_mut()
    } else {
        msg_init_id(img_alloc, sel_init_data, ns_data)
    };
    msg_void_no_args(ns_data, sel_release);

    if ns_image.is_null() {
        return None;
    }
    if msg_bool_no_args(ns_image, sel_is_valid) == 0 {
        msg_void_no_args(ns_image, sel_release);
        return None;
    }
    Some(ns_image)
}

#[cfg(test)]
pub fn can_decode_icns(icns_bytes: &[u8]) -> bool {
    unsafe {
        let Some(ns_image) = alloc_retained_nsimage(icns_bytes) else {
            return false;
        };
        let msg_void_no_args: MsgVoidNoArgs = std::mem::transmute(objc_msgSend as *const ());
        let sel_release = sel_registerName(c"release".as_ptr());
        msg_void_no_args(ns_image, sel_release);
        true
    }
}

pub fn apply_to_nsapplication(icns_bytes: &[u8]) -> bool {
    unsafe {
        let Some(ns_image) = alloc_retained_nsimage(icns_bytes) else {
            return false;
        };
        let msg_id_no_args: MsgIdNoArgs = std::mem::transmute(objc_msgSend as *const ());
        let msg_void_with_id: MsgVoidWithId = std::mem::transmute(objc_msgSend as *const ());
        let msg_void_no_args: MsgVoidNoArgs = std::mem::transmute(objc_msgSend as *const ());

        let ns_app_cls = objc_getClass(c"NSApplication".as_ptr());
        let applied = if !ns_app_cls.is_null() {
            let sel_shared = sel_registerName(c"sharedApplication".as_ptr());
            let ns_app = msg_id_no_args(ns_app_cls, sel_shared);
            if !ns_app.is_null() {
                let sel_set_icon = sel_registerName(c"setApplicationIconImage:".as_ptr());
                msg_void_with_id(ns_app, sel_set_icon, ns_image);
                true
            } else {
                false
            }
        } else {
            false
        };

        let sel_release = sel_registerName(c"release".as_ptr());
        msg_void_no_args(ns_image, sel_release);
        applied
    }
}

pub fn apply_process_name(app_name: &str) -> bool {
    unsafe {
        let msg_id_no_args: MsgIdNoArgs = std::mem::transmute(objc_msgSend as *const ());
        let msg_init_utf8: MsgInitBytesEncoding = std::mem::transmute(objc_msgSend as *const ());
        let msg_void_with_id: MsgVoidWithId = std::mem::transmute(objc_msgSend as *const ());
        let msg_void_no_args: MsgVoidNoArgs = std::mem::transmute(objc_msgSend as *const ());

        let ns_str_cls = objc_getClass(c"NSString".as_ptr());
        let ns_proc_cls = objc_getClass(c"NSProcessInfo".as_ptr());
        if ns_str_cls.is_null() || ns_proc_cls.is_null() {
            return false;
        }

        let sel_alloc = sel_registerName(c"alloc".as_ptr());
        let sel_init_utf8 = sel_registerName(c"initWithBytes:length:encoding:".as_ptr());
        let sel_release = sel_registerName(c"release".as_ptr());
        let sel_proc_info = sel_registerName(c"processInfo".as_ptr());
        let sel_set_name = sel_registerName(c"setProcessName:".as_ptr());

        let str_alloc = msg_id_no_args(ns_str_cls, sel_alloc);
        if str_alloc.is_null() {
            return false;
        }
        let ns_str = msg_init_utf8(
            str_alloc,
            sel_init_utf8,
            app_name.as_ptr(),
            app_name.len(),
            NS_UTF8_STRING_ENCODING,
        );
        if ns_str.is_null() {
            return false;
        }

        let proc_info = msg_id_no_args(ns_proc_cls, sel_proc_info);
        let applied = if !proc_info.is_null() {
            msg_void_with_id(proc_info, sel_set_name, ns_str);
            true
        } else {
            false
        };

        msg_void_no_args(ns_str, sel_release);
        applied
    }
}
