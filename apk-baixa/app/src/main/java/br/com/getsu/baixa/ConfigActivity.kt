package br.com.getsu.baixa

import android.os.Bundle
import android.text.InputType
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import kotlin.concurrent.thread

/**
 * Servidor, operador e senha (só salva se o servidor aceitar a senha), mais a empresa e o tema do app inteiro
 * (a versão de celular lê os dois pela ponte MaziApp; antes ficavam no topo da página).
 */
class ConfigActivity : AppCompatActivity() {

    companion object {
        /** Os mesmos nomes curtos de EMPRESAS em public/js/mobile.js (a API devolve a razão social). */
        val NOMES_CURTOS = mapOf(1 to "Mazi Máquinas", 3 to "Mazi Automotiva", 5 to "Castersul")
    }

    private lateinit var cfg: Config
    private lateinit var ui: Ui
    private lateinit var boxEmpresa: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        cfg = Config(this)
        montar()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            // sem configuração não há o que mostrar: voltar sai do app em vez de reabrir esta tela em loop
            override fun handleOnBackPressed() {
                if (cfg.completa) finish() else finishAffinity()
            }
        })
        if (cfg.completa) carregarEmpresas(cfg.servidor, cfg.senha)
    }

    private fun montar() {
        ui = Ui(this, Paleta.de(this))
        val p = ui.p
        pintarBarras(p, getString(R.string.configurar))
        val col = ui.coluna(16)

        fun rotulo(t: String, topo: Int = 16) = col.addView(ui.texto(t, 13f, p.text2, true), ui.lp(topo = topo, baixo = 6))

        rotulo("ENDEREÇO DO GERENCIADOR", 4)
        val edServidor = ui.campo("http://192.168.0.10:3000").apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setText(cfg.servidor)
        }
        col.addView(edServidor)
        rotulo("OPERADOR (vai no movimento do ERP)")
        val edOperador = ui.campo("Seu nome").apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS
            filters = arrayOf(android.text.InputFilter.LengthFilter(30))
            setText(cfg.operador)
        }
        col.addView(edOperador)
        rotulo("SENHA (almoxarife ou PCP)")
        val edSenha = ui.campo("••••••").apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            setText(cfg.senha)
        }
        col.addView(edSenha)

        val txStatus = ui.texto("", 14f, p.text2)
        val btSalvar = ui.botao("Testar e salvar", primario = true)
        col.addView(btSalvar, ui.lp(topo = 18))
        col.addView(txStatus, ui.lp(topo = 10))

        rotulo("EMPRESA", 26)
        boxEmpresa = ui.coluna()
        col.addView(boxEmpresa)
        desenharEmpresas(listOf(cfg.empresaId to (cfg.empresaNome.ifEmpty { "Empresa ${cfg.empresaId}" })))

        rotulo("TEMA", 22)
        col.addView(ui.segmentado(listOf("dark" to "Escuro", "light" to "Claro"), cfg.tema) { t ->
            cfg.tema = t
            recreate() // repinta esta tela; a página e a Baixa leem o tema ao voltar
        })

        btSalvar.setOnClickListener {
            esconderTeclado(it)
            // O Gerenciador roda só em http (sem certificado): https:// daria "Unable to parse TLS packet header".
            var servidor = edServidor.text.toString().trim().trimEnd('/')
                .replaceFirst(Regex("^https://", RegexOption.IGNORE_CASE), "http://")
            if (servidor.isNotEmpty() && !servidor.startsWith("http://", ignoreCase = true)) servidor = "http://$servidor"
            edServidor.setText(servidor)
            val operador = edOperador.text.toString().trim()
            val senha = edSenha.text.toString()
            if (servidor.isEmpty() || operador.isEmpty() || senha.isEmpty()) {
                txStatus.setTextColor(p.redText)
                txStatus.text = "Preencha os três campos."
                return@setOnClickListener
            }
            btSalvar.isEnabled = false
            txStatus.setTextColor(p.text2)
            txStatus.text = "Testando…"
            thread {
                try {
                    val r = Api(servidor, senha).conferirSenha()
                    runOnUiThread {
                        cfg.servidor = servidor
                        cfg.operador = operador
                        cfg.senha = senha
                        txStatus.setTextColor(p.green)
                        txStatus.text = "Salvo. Perfil: " + r.optString("papel") +
                            (if (!r.optBoolean("consumoAtivo")) "\nAtenção: a baixa está desativada no servidor." else "")
                        btSalvar.isEnabled = true
                        carregarEmpresas(servidor, senha)
                    }
                } catch (e: Exception) {
                    runOnUiThread {
                        txStatus.setTextColor(p.redText)
                        val m = e.message ?: e.javaClass.simpleName
                        txStatus.text = "Não salvou: " + when {
                            e is ApiErro && e.status == 404 -> "o servidor respondeu, mas não tem as rotas do app (reinicie o Gerenciador)."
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

        setContentView(ScrollView(this).apply {
            setBackgroundColor(p.bg)
            addView(col)
        })
    }

    private fun desenharEmpresas(lista: List<Pair<Int, String>>) {
        boxEmpresa.removeAllViews()
        val ops = lista.map { it.first.toString() to it.second }
        boxEmpresa.addView(ui.segmentado(ops, cfg.empresaId.toString()) { v ->
            cfg.empresaId = v.toInt()
            cfg.empresaNome = lista.first { it.first.toString() == v }.second
        })
    }

    private fun carregarEmpresas(servidor: String, senha: String) {
        thread {
            try {
                val arr = Api(servidor, senha).empresas()
                val lista = (0 until arr.length()).map {
                    val o = arr.getJSONObject(it)
                    val id = o.getInt("id")
                    id to (NOMES_CURTOS[id] ?: o.optString("nome"))
                }
                if (lista.isEmpty()) return@thread
                runOnUiThread {
                    if (lista.none { it.first == cfg.empresaId }) cfg.empresaId = lista[0].first
                    cfg.empresaNome = lista.first { it.first == cfg.empresaId }.second
                    desenharEmpresas(lista)
                }
            } catch (_: Exception) {
                // sem rede: fica a empresa salva
            }
        }
    }
}
