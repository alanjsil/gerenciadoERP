package br.com.getsu.baixa

import android.app.admin.DeviceAdminReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Receiver de administração do aparelho (DPC). É ele que o `dpm set-device-owner` aponta:
 *   adb shell dpm set-device-owner br.com.getsu.baixa/.KioskAdminReceiver
 */
class KioskAdminReceiver : DeviceAdminReceiver() {
    override fun onEnabled(context: Context, intent: Intent) {
        Log.i("MaziKiosk", "Device admin habilitado")
    }

    override fun onDisabled(context: Context, intent: Intent) {
        Log.i("MaziKiosk", "Device admin desabilitado")
    }
}
