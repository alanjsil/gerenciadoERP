package br.com.getsu.baixa

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.app.AlertDialog
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import android.widget.Toast

/**
 * Modo quiosque (Lock Task) do app. Só age quando o app é Device Owner; fora disso não faz nada,
 * então o mesmo APK roda normalmente em qualquer outro celular.
 *
 * Como virar Device Owner (aparelho sem contas Google e com um único usuário):
 *   adb install -r app-debug.apk
 *   adb shell dpm set-device-owner br.com.getsu.baixa/.KioskAdminReceiver
 * Saída: menu ⋮ > "Quiosque…" > "Remover Device Owner" (ou factory reset).
 */
object Kiosk {
    private const val TAG = "MaziKiosk"
    private const val PREFS = "kiosk"
    private const val K_ATIVO = "ativo"
    private const val K_HOME = "home_ok"
    private const val ALIAS = "br.com.getsu.baixa.KioskHome"

    private fun admin(c: Context) = ComponentName(c, KioskAdminReceiver::class.java)
    private fun dpm(c: Context) = c.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
    private fun prefs(c: Context) = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun isOwner(c: Context) = dpm(c).isDeviceOwnerApp(c.packageName)
    private fun ativo(c: Context) = prefs(c).getBoolean(K_ATIVO, true)

    /** true enquanto o aparelho está em Lock Task (o "voltar" na raiz não deve sair do app). */
    fun travado(c: Context): Boolean {
        val am = c.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        return am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE
    }

    private fun alias(c: Context, ligado: Boolean) {
        c.packageManager.setComponentEnabledSetting(
            ComponentName(c.packageName, ALIAS),
            if (ligado) PackageManager.COMPONENT_ENABLED_STATE_ENABLED
            else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
            PackageManager.DONT_KILL_APP
        )
    }

    private const val IMERSIVO = android.view.View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or android.view.View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY

    /**
     * Esconde a barra de navegação (o botão voltar que sobra no Lock Task do Android 6) em toda tela do app, enquanto o
     * quiosque está ativo. Arrastar da borda de baixo a mostra por alguns segundos. Fora do quiosque, devolve a barra.
     */
    fun imersivo(a: Activity) {
        val dv = a.window.decorView
        if (isOwner(a) && ativo(a)) {
            dv.systemUiVisibility = IMERSIVO
            // teclado/diálogo costumam devolver a barra: esconde de novo
            dv.setOnSystemUiVisibilityChangeListener { v ->
                if (v and android.view.View.SYSTEM_UI_FLAG_HIDE_NAVIGATION == 0) {
                    dv.postDelayed({ if (isOwner(a) && ativo(a)) dv.systemUiVisibility = IMERSIVO }, 1500)
                }
            }
        } else {
            dv.setOnSystemUiVisibilityChangeListener(null)
            dv.systemUiVisibility = 0
        }
    }

    /** Chamar no onResume da tela inicial: liga o quiosque se o app for Device Owner. */
    fun aplicar(a: Activity) {
        if (!isOwner(a) || !ativo(a)) return
        imersivo(a)
        try {
            val d = dpm(a)
            val adm = admin(a)
            d.setLockTaskPackages(adm, arrayOf(a.packageName))
            // sem diálogo de permissão (um diálogo de outro pacote seria bloqueado no Lock Task)
            d.setPermissionGrantState(
                adm, a.packageName, Manifest.permission.CAMERA,
                DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED
            )
            if (Build.VERSION.SDK_INT >= 28) d.setLockTaskFeatures(adm, 0)
            if (!prefs(a).getBoolean(K_HOME, false)) {
                // o app vira a tela inicial do aparelho: depois de reiniciar, abre direto nele
                alias(a, true)
                val f = IntentFilter(Intent.ACTION_MAIN).apply {
                    addCategory(Intent.CATEGORY_HOME)
                    addCategory(Intent.CATEGORY_DEFAULT)
                }
                d.addPersistentPreferredActivity(adm, f, ComponentName(a.packageName, ALIAS))
                prefs(a).edit().putBoolean(K_HOME, true).apply()
            }
            val am = a.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            if (am.lockTaskModeState == ActivityManager.LOCK_TASK_MODE_NONE) a.startLockTask()
        } catch (e: Exception) {
            Log.e(TAG, "falha ao aplicar o quiosque", e)
        }
    }

    /** Desliga o Lock Task e devolve a tela inicial normal (continua Device Owner). */
    private fun sair(a: Activity) {
        prefs(a).edit().putBoolean(K_ATIVO, false).putBoolean(K_HOME, false).apply()
        try { a.stopLockTask() } catch (_: Exception) { /* não estava em Lock Task */ }
        try {
            val d = dpm(a)
            d.clearPackagePersistentPreferredActivities(admin(a), a.packageName)
            d.setLockTaskPackages(admin(a), arrayOf())
        } catch (e: Exception) {
            Log.e(TAG, "falha ao sair do quiosque", e)
        }
        alias(a, false)
        imersivo(a)
    }

    /** Menu ⋮ > "Quiosque…" */
    fun menu(a: Activity) {
        if (!isOwner(a)) {
            Toast.makeText(a, "Este aparelho não é Device Owner.", Toast.LENGTH_LONG).show()
            return
        }
        val opcoes = arrayOf(
            if (ativo(a)) "Sair do modo quiosque" else "Reativar o modo quiosque",
            "Remover Device Owner"
        )
        AlertDialog.Builder(a)
            .setTitle("Quiosque")
            .setItems(opcoes) { _, i ->
                when (i) {
                    0 -> if (ativo(a)) sair(a) else {
                        prefs(a).edit().putBoolean(K_ATIVO, true).apply()
                        aplicar(a)
                    }
                    1 -> confirmarRemocao(a)
                }
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun confirmarRemocao(a: Activity) {
        AlertDialog.Builder(a)
            .setTitle("Remover Device Owner?")
            .setMessage("O app deixa de gerenciar o aparelho e o quiosque é desligado.")
            .setPositiveButton("Remover") { _, _ ->
                sair(a)
                try {
                    @Suppress("DEPRECATION")
                    dpm(a).clearDeviceOwnerApp(a.packageName)
                    Toast.makeText(a, "Device Owner removido.", Toast.LENGTH_LONG).show()
                } catch (e: Exception) {
                    Log.e(TAG, "falha ao remover o Device Owner", e)
                }
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }
}
