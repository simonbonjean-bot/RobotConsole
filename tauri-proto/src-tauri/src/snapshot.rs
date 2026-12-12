//! Image PNG d'un webview, pour le remplacer le temps qu'un menu ou un dialogue soit ouvert.

#[cfg(windows)]
pub fn png(view: &tauri::Webview) -> Result<Vec<u8>, String> {
    use std::{sync::mpsc, time::Duration};
    use webview2_com::{CapturePreviewCompletedHandler, Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG};
    use windows::Win32::{
        Foundation::HGLOBAL,
        System::Com::{IStream, StructuredStorage::CreateStreamOnHGlobal, STREAM_SEEK_SET},
    };

    unsafe fn read_all(stream: &IStream) -> windows_core::Result<Vec<u8>> {
        stream.Seek(0, STREAM_SEEK_SET, None)?;
        let mut bytes = Vec::new();
        let mut chunk = [0u8; 64 * 1024];
        loop {
            let mut read = 0u32;
            stream.Read(chunk.as_mut_ptr().cast(), chunk.len() as u32, Some(&mut read)).ok()?;
            if read == 0 {
                return Ok(bytes);
            }
            bytes.extend_from_slice(&chunk[..read as usize]);
        }
    }

    let (sender, receiver) = mpsc::channel::<Result<Vec<u8>, String>>();
    // La capture se termine sur le fil principal : on l'y démarre et on attend le résultat ailleurs.
    view.with_webview(move |platform| unsafe {
        let failed = sender.clone();
        let start = || -> windows_core::Result<()> {
            let webview = platform.controller().CoreWebView2()?;
            let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true)?;
            let target = stream.clone();
            let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                let _ = sender.send(result.and_then(|()| read_all(&target)).map_err(|e| e.to_string()));
                Ok(())
            }));
            webview.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &handler)
        };
        if let Err(error) = start() {
            let _ = failed.send(Err(error.to_string()));
        }
    })
    .map_err(|e| e.to_string())?;
    receiver.recv_timeout(Duration::from_secs(2)).map_err(|_| "capture trop longue".to_string())?
}

// macOS et Linux : pas encore de capture, la page est seulement masquée.
#[cfg(not(windows))]
pub fn png(_view: &tauri::Webview) -> Result<Vec<u8>, String> {
    Ok(Vec::new())
}
