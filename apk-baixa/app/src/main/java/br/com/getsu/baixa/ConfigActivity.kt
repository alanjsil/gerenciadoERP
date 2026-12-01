package br.com.getsu.baixa

import android.graphics.Color
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import kotlin.concurrent.thread

/** Endereço do servidor, operador e senha; só salva se o servidor aceitar a senha. */
class ConfigActivity : AppCompatActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_config)
        val cfg = Config(this)
        val edServidor = findViewById<EditText>(R.id.edServidor)
        val edOperador = findViewById<EditText>(R.id.edOperador)
        val edSenha = findViewById<EditText>(R.id.edSenha)
        val btSalvar = findViewById<Button>(R.id.btSalvar)
        val txStatus = findViewById<TextView>(R.id.txStatus)
        edServidor.setText(cfg.servidor)
        edOperador.setText(cfg.operador)
        edSenha.setText(cfg.senha)
        onBackPressedDispatcher.addCallback(this, object : androidx.activity.OnBackPressedCallback(true) {
            // sem configuração não há o que mostrar: voltar sai do app em vez de reabrir esta tela em loop
            override fun handleOnBackPressed() {
                if (cfg.completa) finish() else finishAffinity()
            }
        })

        btSalvar.setOnClickListener {
            // O Gerenciador roda só em http (sem certificado): https:// daria "Unable to parse TLS packet header".
            var servidor = edServidor.text.toString().trim().trimEnd('/')
                .replaceFirst(Regex("^https://", RegexOption.IGNORE_CASE), "http://")
            if (servidor.isNotEmpty() && !servidor.startsWith("http://", ignoreCase = true)) servidor = "http://$servidor"
            edServidor.setText(servidor)
            val operador = edOperador.text.toString().trim()
            val senha = edSenha.text.toString()
            if (servidor.isEmpty() || operador.isEmpty() || senha.isEmpty()) {
                txStatus.setTextColor(Color.RED)
                txStatus.text = "Preencha os três campos."
                return@setOnClickListener
            }
            btSalvar.isEnabled = false
            txStatus.setTextColor(Color.DKGRAY)
            txStatus.text = "Testando…"
            thread {
                try {
                    val r = Api(servidor, senha).conferirSenha()
                    runOnUiThread {
                        cfg.servidor = servidor
                        cfg.operador = operador
                        cfg.senha = senha
                        txStatus.setTextColor(Color.rgb(0, 120, 0))
                        txStatus.text = "Salvo. Perfil: " + r.optString("papel") +
                            (if (!r.optBoolean("consumoAtivo")) "\nAtenção: a baixa está desativada no servidor." else "")
                        btSalvar.isEnabled = true
                        if (r.optBoolean("consumoAtivo")) finish()
                    }
                } catch (e: Exception) {
                    runOnUiThread {
                        txStatus.setTextColor(Color.RED)
                        val m = e.message ?: e.javaClass.simpleName
                        txStatus.text = "Não salvou: " + when {
                            e is ApiErro && e.status == 404 -> "o servidor respondeu, mas não tem as rotas do app (reinicie o serviço do Gerenciador)."
                            e is ApiErro -> m
                            m.contains("TLS", true) || m.contains("SSL", true) -> "use http:// (o servidor não tem https)."
                            e is java.net.ConnectException || e is java.net.SocketTimeoutException ->
                                "não conectou em $servidor. Confira IP/porta e se o celular está no Wi-Fi da empresa."
                            else -> m
                        }
                        btSalvar.isEnabled = true
                    }
                }
            }
        }
    }
}
