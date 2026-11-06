use localtimer::tray::tray_icon_bytes;

#[test]
fn dark_theme_maps_to_dark_tray_icon() {
    assert_eq!(
        tray_icon_bytes(true),
        include_bytes!("../icons/tray-32x32-dark.png")
    );
}

#[test]
fn light_theme_maps_to_light_tray_icon() {
    assert_eq!(
        tray_icon_bytes(false),
        include_bytes!("../icons/tray-32x32-light.png")
    );
}
