//! Prueba suelta: ¿puede un programa normal (sin paquete MSIX, como Bloom)
//! leer, abrir y descartar las notificaciones de Windows?
//!
//! El texto de los mensajes solo sale en esta ventana. El reporte guarda qué
//! app avisó y si cada paso funcionó, nunca el contenido.

use std::collections::HashSet;
use std::fmt::Debug;
use std::io::BufRead;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use windows::core::{Result, RuntimeType};
use windows::Foundation::{Size, TypedEventHandler};
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_SINGLETHREADED};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_REMOVE,
};
use windows::UI::Notifications::Management::{
    UserNotificationListener, UserNotificationListenerAccessStatus,
};
use windows::UI::Notifications::{
    KnownNotificationBindings, NotificationKinds, UserNotification, UserNotificationChangedEventArgs,
};
use windows_future::{AsyncStatus, IAsyncOperation};

const DURACION: Duration = Duration::from_secs(300);

struct Reporte(Vec<String>);

impl Reporte {
    fn linea(&mut self, texto: String) {
        println!("{texto}");
        self.0.push(texto);
    }

    fn paso<T: Debug>(&mut self, nombre: &str, resultado: &Result<T>) {
        match resultado {
            Ok(valor) => self.linea(format!("[OK]    {nombre}: {valor:?}")),
            Err(e) => self.linea(format!(
                "[FALLA] {nombre}: 0x{:08X} {}",
                e.code().0,
                e.message()
            )),
        }
    }

    fn guardar(&self) {
        let ruta = std::env::current_exe()
            .ok()
            .and_then(|exe| Some(exe.parent()?.join("resultado-notificaciones.txt")))
            .unwrap_or_else(|| "resultado-notificaciones.txt".into());
        match std::fs::write(&ruta, self.0.join("\r\n")) {
            Ok(()) => println!("\nReporte guardado en: {}", ruta.display()),
            Err(e) => println!("\nNo se pudo guardar el reporte: {e}"),
        }
    }
}

fn bombear() {
    let mut msg = MSG::default();
    unsafe {
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

/// Espera sin bloquear los mensajes de la ventana: Windows puede necesitarlos
/// para mostrar la pregunta de permiso.
fn esperar<T: RuntimeType + 'static>(op: IAsyncOperation<T>) -> Result<T> {
    while op.Status()? == AsyncStatus::Started {
        bombear();
        std::thread::sleep(Duration::from_millis(10));
    }
    op.GetResults()
}

fn leer(listener: &UserNotificationListener) -> Result<Vec<UserNotification>> {
    let lista = esperar(listener.GetNotificationsAsync(NotificationKinds::Toast)?)?;
    (0..lista.Size()?).map(|i| lista.GetAt(i)).collect()
}

fn textos(n: &UserNotification) -> Result<Vec<String>> {
    let enlace = n
        .Notification()?
        .Visual()?
        .GetBinding(&KnownNotificationBindings::ToastGeneric()?)?;
    let elementos = enlace.GetTextElements()?;
    (0..elementos.Size()?)
        .map(|i| Ok(elementos.GetAt(i)?.Text()?.to_string()))
        .collect()
}

struct Ultima {
    id: u32,
    app: String,
    app_id: Option<String>,
}

fn mostrar(reporte: &mut Reporte, n: &UserNotification) -> Result<Ultima> {
    let id = n.Id()?;
    let info = n.AppInfo();
    let app = info
        .as_ref()
        .ok()
        .and_then(|i| i.DisplayInfo().ok()?.DisplayName().ok())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "(sin nombre)".into());
    let app_id = info
        .as_ref()
        .ok()
        .and_then(|i| i.AppUserModelId().ok())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty());
    let icono = info.as_ref().is_ok_and(|i| {
        i.DisplayInfo()
            .and_then(|d| {
                d.GetLogo(Size {
                    Width: 64.0,
                    Height: 64.0,
                })
            })
            .is_ok()
    });
    let texto = textos(n);
    println!();
    reporte.linea(format!(
        "NUEVA: app={app} | id={} | ícono={} | líneas de texto={}",
        app_id.as_deref().unwrap_or("no disponible"),
        if icono { "sí" } else { "no" },
        texto.as_ref().map_or_else(
            |e| format!("error 0x{:08X}", e.code().0),
            |t| t.len().to_string()
        ),
    ));
    for linea in texto.unwrap_or_default() {
        println!("    {linea}");
    }
    println!("  -> escribe a + Enter para abrir la app, d + Enter para descartarla");
    Ok(Ultima { id, app, app_id })
}

fn probar(reporte: &mut Reporte) -> Result<()> {
    unsafe { RoInitialize(RO_INIT_SINGLETHREADED)? };
    let listener = UserNotificationListener::Current();
    reporte.paso(
        "Crear el lector",
        &listener.as_ref().map(|_| ()).map_err(Clone::clone),
    );
    let listener = listener?;

    reporte.paso("Permiso antes de pedirlo", &listener.GetAccessStatus());
    println!("Pidiendo permiso. Si Windows pregunta, acepta...");
    let permiso = listener.RequestAccessAsync().and_then(esperar);
    reporte.paso("Pedir permiso", &permiso);
    if permiso.is_ok_and(|p| p != UserNotificationListenerAccessStatus::Allowed) {
        reporte.linea("Sin permiso Allowed: Windows devolverá la lista vacía.".into());
    }

    // El aviso inmediato es lo que suele necesitar un paquete; si falla, se
    // puede revisar la lista cada cierto tiempo, como hace el ciclo de abajo.
    let (tx_evento, rx_evento) = mpsc::channel();
    let al_cambiar =
        TypedEventHandler::<UserNotificationListener, UserNotificationChangedEventArgs>::new(
            move |_, _| {
                let _ = tx_evento.send(());
                Ok(())
            },
        );
    let evento = listener.NotificationChanged(&al_cambiar);
    reporte.paso("Aviso inmediato (NotificationChanged)", &evento);

    let iniciales = leer(&listener);
    reporte.paso(
        "Leer las notificaciones que ya había",
        &iniciales.as_ref().map(Vec::len).map_err(Clone::clone),
    );
    let mut vistas: HashSet<u32> = iniciales?.iter().filter_map(|n| n.Id().ok()).collect();

    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        for linea in std::io::stdin().lock().lines().map_while(|l| l.ok()) {
            if tx.send(linea.trim().to_lowercase()).is_err() {
                break;
            }
        }
    });

    println!("\nListo. Pide que te escriban por WhatsApp (con el chat cerrado).");
    println!("La prueba dura 5 minutos. Escribe q + Enter para terminar antes.\n");
    let inicio = Instant::now();
    let mut ultima: Option<Ultima> = None;
    let mut avisos = 0;
    let mut nuevas = 0;
    let mut error_visto = false;
    while inicio.elapsed() < DURACION {
        bombear();
        avisos += rx_evento.try_iter().count();
        match leer(&listener) {
            Ok(lista) => {
                for n in lista {
                    let Ok(id) = n.Id() else { continue };
                    if vistas.insert(id) {
                        nuevas += 1;
                        match mostrar(reporte, &n) {
                            Ok(u) => ultima = Some(u),
                            Err(e) => reporte.paso::<()>("Leer una notificación", &Err(e)),
                        }
                    }
                }
            }
            Err(e) if !error_visto => {
                error_visto = true;
                reporte.paso::<()>("Volver a leer la lista", &Err(e));
            }
            Err(_) => {}
        }
        match (rx.try_recv().as_deref(), &ultima) {
            (Ok("q"), _) => break,
            (Ok("a" | "d"), None) => println!("Todavía no ha llegado ninguna."),
            (Ok("a"), Some(u)) => match &u.app_id {
                Some(id) => {
                    let abierta = std::process::Command::new("explorer.exe")
                        .arg(format!("shell:AppsFolder\\{id}"))
                        .spawn()
                        .is_ok();
                    reporte.linea(format!("ABRIR {}: orden enviada={abierta}", u.app));
                }
                None => reporte.linea(format!("ABRIR {}: no se conoce su id", u.app)),
            },
            (Ok("d"), Some(u)) => {
                let quitada = listener.RemoveNotification(u.id);
                reporte.paso(&format!("Descartar la de {}", u.app), &quitada);
                std::thread::sleep(Duration::from_millis(500));
                let sigue =
                    leer(&listener).map(|l| l.iter().any(|n| n.Id().is_ok_and(|id| id == u.id)));
                reporte.paso("¿Sigue en la lista?", &sigue);
            }
            _ => {}
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    if let Ok(token) = evento {
        let _ = listener.RemoveNotificationChanged(token);
    }
    reporte.linea(format!(
        "TOTAL: {nuevas} notificaciones nuevas, {avisos} avisos inmediatos"
    ));
    Ok(())
}

fn main() {
    println!("Prueba de notificaciones de Windows (no modifica Bloom)\n");
    let mut reporte = Reporte(Vec::new());
    if let Err(e) = probar(&mut reporte) {
        reporte.paso::<()>("La prueba se detuvo", &Err(e));
    }
    reporte.guardar();
    println!("Ya puedes cerrar esta ventana.");
    std::thread::sleep(Duration::from_secs(600));
}
