package br.com.getsu.baixa

import android.os.Bundle
import android.text.InputType
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import kotlin.concurrent.thread

/**
 * Endereço do servidor (só salva se ele responder), mais a empresa e o tema do app inteiro
 * (a versão de celular lê os dois pela ponte MaziApp; antes ficavam no topo da página).
 * Não há operador nem senha aqui: o login do Focco é pedido na própria tela de Baixa, só ao gravar.
 */
class ConfigActivity : AppCompatActivity() {

    companion object {
        /** Os mesmos nomes curtos de EMPRESAS em public/js/mobile.js (a API devolve a razão social). */
        private const val PIN = "197312"
        val NOMES_CURTOS = mapOf(1 to "Mazi Máquinas", 3 to "Mazi Automotiva", 5 to "Castersul")
    }

    private lateinit var cfg: Config
    private lateinit var ui: Ui
    private lateinit var boxEmpresa: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        cfg = Config(this)
        liberado = savedInstanceState?.getBoolean("pin_ok") == true || !cfg.completa
        ui = Ui(this, Paleta.de(this))
        montar()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            // sem configuração não há o que mostrar: voltar sai do app em vez de reabrir esta tela em loop
            override fun handleOnBackPressed() {
                if (cfg.completa) finish() else finishAffinity()
            }
        })
        if (cfg.completa) carregarEmpresas(cfg.servidor)
    }

    private var liberado = false

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean("pin_ok", liberado) // recreate() do tema não pede o PIN de novo
    }

    /** "Área da TI" (servidor e quiosque) só abre com o PIN; no primeiro uso, sem configuração, já vem aberta. */
    private fun pedirPin(aoLiberar: () -> Unit) {
        val p = ui.p
        val box = ui.coluna(18).apply { background = ui.fundo(p.card, 20, p.border) }
        box.addView(ui.texto("PIN de configuração", 17f, p.heading, true))
        val ed = ui.campo("PIN").apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            imeOptions = EditorInfo.IME_ACTION_DONE
        }
        box.addView(ed, ui.lp(topo = 12))
        val erro = ui.texto("", 14f, p.redText)
        box.addView(erro, ui.lp(topo = 6))
        val linha = ui.linha()
        val btCancelar = ui.botao("Cancelar")
        val btOk = ui.botao("Entrar", primario = true)
        linha.addView(btCancelar, LinearLayout.LayoutParams(0, ui.dp(52), 1f))
        linha.addView(btOk, LinearLayout.LayoutParams(0, ui.dp(52), 1.4f).apply { marginStart = ui.dp(10) })
        box.addView(linha, ui.lp(topo = 8))
        val dlg = android.app.Dialog(this).apply {
            setContentView(box)
            window?.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(android.graphics.Color.TRANSPARENT))
            window?.setLayout((resources.displayMetrics.widthPixels * 0.92).toInt(), ViewGroup.LayoutParams.WRAP_CONTENT)
            window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
        }
        fun conferir() {
            if (ed.text.toString() == PIN) {
                liberado = true
                dlg.dismiss()
                aoLiberar()
            } else {
                erro.text = "PIN incorreto."
                ed.setText("")
            }
        }
        btCancelar.setOnClickListener { dlg.cancel() }
        btOk.setOnClickListener { conferir() }
        ed.setOnEditorActionListener { _, a, _ -> if (a == EditorInfo.IME_ACTION_DONE) { conferir(); true } else false }
        dlg.show()
        ed.requestFocus()
    }

    private fun montar() {
        val p = ui.p
        pintarBarras(p, getString(R.string.configurar))
        val col = ui.coluna(16)

        fun rotulo(t: String, topo: Int = 16) = col.addView(ui.texto(t, 13f, p.text2, true), ui.lp(topo = topo, baixo = 6))

        val boxTi = ui.coluna()
        fun rotuloTi(t: String, topo: Int = 16) = boxTi.addView(ui.texto(t, 13f, p.text2, true), ui.lp(topo = topo, baixo = 6))

        rotulo("EMPRESA", 4)
        boxEmpresa = ui.coluna()
        col.addView(boxEmpresa)
        desenharEmpresas(listOf(cfg.empresaId to (cfg.empresaNome.ifEmpty { "Empresa ${cfg.empresaId}" })))

        rotulo("TEMA", 22)
        col.addView(ui.segmentado(listOf("dark" to "Escuro", "light" to "Claro"), cfg.tema) { t ->
            cfg.tema = t
            recreate() // repinta esta tela; a página e a Baixa leem o tema ao voltar
        })

        val btTi = ui.botao("Área da TI")
        col.addView(btTi, ui.lp(topo = 28))
        col.addView(boxTi)
        fun abrirTi() { liberado = true; btTi.visibility = android.view.View.GONE; boxTi.visibility = android.view.View.VISIBLE }
        btTi.setOnClickListener { pedirPin { abrirTi() } }
        if (liberado) abrirTi() else boxTi.visibility = android.view.View.GONE

        rotuloTi("ENDEREÇO DO GERENCIADOR", 26)
        val edServidor = ui.campo("http://192.168.0.10:3000").apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setText(cfg.servidor)
        }
        boxTi.addView(edServidor)
        boxTi.addView(
            ui.texto("O login do Focco (usuário e senha do ERP) é pedido só ao baixar; consultar OF e etiquetas não precisa.", 13f, p.text2),
            ui.lp(topo = 10)
        )

        val txStatus = ui.texto("", 14f, p.text2)
        val btSalvar = ui.botao("Testar e salvar", primario = true)
        boxTi.addView(btSalvar, ui.lp(topo = 18))
        boxTi.addView(txStatus, ui.lp(topo = 10))

        rotuloTi("QUIOSQUE", 26)
        boxTi.addView(ui.botao("Modo quiosque…").apply { setOnClickListener { Kiosk.menu(this@ConfigActivity) } })

        btSalvar.setOnClickListener {
            esconderTeclado(it)
            // O Gerenciador roda só em http (sem certificado): https:// daria "Unable to parse TLS packet header".
            var servidor = edServidor.text.toString().trim().trimEnd('/')
                .replaceFirst(Regex("^https://", RegexOption.IGNORE_CASE), "http://")
            if (servidor.isNotEmpty() && !servidor.startsWith("http://", ignoreCase = true)) servidor = "http://$servidor"
            edServidor.setText(servidor)
            if (servidor.isEmpty()) {
                txStatus.setTextColor(p.redText)
                txStatus.text = "Informe o endereço do Gerenciador."
                return@setOnClickListener
            }
            btSalvar.isEnabled = false
            txStatus.setTextColor(p.text2)
            txStatus.text = "Testando…"
            thread {
                try {
                    Api(servidor).empresas() // rota de leitura, sem login: só prova que o servidor responde
                    runOnUiThread {
                        if (cfg.servidor != servidor) SessaoFocco.limpar() // outro servidor: o token não vale
                        cfg.servidor = servidor
                        txStatus.setTextColor(p.green)
                        txStatus.text = "Salvo."
                        btSalvar.isEnabled = true
                        carregarEmpresas(servidor)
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

    private fun carregarEmpresas(servidor: String) {
        thread {
            try {
                val arr = Api(servidor).empresas()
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
