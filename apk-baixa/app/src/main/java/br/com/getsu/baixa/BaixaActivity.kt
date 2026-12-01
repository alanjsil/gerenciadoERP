package br.com.getsu.baixa

import android.app.Dialog
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import org.json.JSONObject
import java.text.NumberFormat
import java.util.Locale
import java.util.UUID
import kotlin.concurrent.thread

/**
 * Baixa de componentes da OF (requisição 110 no ERP, a mesma regra da tela "Consumo de Componentes").
 * Dois caminhos que dão no mesmo diálogo de prévia + quantidade editável + Baixar:
 *  - digitar a OF -> lista dos componentes -> tocar em um -> baixar; a lista recarrega e segue o próximo;
 *  - Ler QR da etiqueta -> carrega a lista da OF da etiqueta e já abre o componente dela.
 * A empresa da busca por número é a de Configurar; a do QR é a gravada na etiqueta.
 * O token é gerado a cada diálogo aberto: tocar "Baixar" de novo depois de um erro de rede não duplica.
 * Visual: mesma paleta e cartões da versão de celular (Paleta/Ui em Ui.kt).
 */
class BaixaActivity : AppCompatActivity() {

    private data class Comp(
        val demandaId: Long, val cod: String, val desc: String, val masc: String, val almox: String,
        val qtde: Double, val requis: Double, val pend: Double, val final: Boolean, val estoque: Double, val um: String,
    )

    private lateinit var cfg: Config
    private lateinit var ui: Ui
    private val p get() = ui.p
    private lateinit var edOrdem: android.widget.EditText
    private lateinit var txMsg: TextView
    private lateinit var cab: LinearLayout
    private lateinit var lista: LinearLayout
    private lateinit var scroll: ScrollView

    private var ordemAtual: String? = null
    private var empresaOrdem = 1
    private var ordemEncerrada = false
    private var consumoAtivo = true
    private var comps = listOf<Comp>()
    private var ocupado = false

    private val fmt: NumberFormat = NumberFormat.getNumberInstance(Locale("pt", "BR")).apply { maximumFractionDigits = 3 }

    private val leitor = registerForActivityResult(ScanContract()) { r ->
        r.contents?.let { lerQr(it.trim()) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        cfg = Config(this)
        ui = Ui(this, Paleta.de(this))
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        pintarBarras(p, "Baixa de componentes")
        montarTela()
    }

    override fun onSupportNavigateUp(): Boolean {
        finish()
        return true
    }

    override fun onResume() {
        super.onResume()
        if (!cfg.completa) startActivity(Intent(this, ConfigActivity::class.java))
    }

    private fun api() = Api(cfg.servidor, cfg.senha)

    // ---- tela -----------------------------------------------------------------------------------------
    private fun montarTela() {
        val raiz = ui.coluna().apply {
            setBackgroundColor(p.bg)
            setPadding(ui.dp(12), ui.dp(12), ui.dp(12), 0)
        }
        // busca (como o .m-busca da página) + botões
        edOrdem = ui.campo("Nº da OF", 20f).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
            imeOptions = EditorInfo.IME_ACTION_SEARCH
            filters = arrayOf(android.text.InputFilter.LengthFilter(12))
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            setOnEditorActionListener { _, acao, _ ->
                if (acao == EditorInfo.IME_ACTION_SEARCH) { buscarDigitada(); true } else false
            }
        }
        val linha = ui.linha()
        linha.addView(edOrdem, LinearLayout.LayoutParams(0, -2, 1f))
        linha.addView(ui.botao("Buscar").apply { setOnClickListener { buscarDigitada() } },
            LinearLayout.LayoutParams(-2, ui.dp(52)).apply { marginStart = ui.dp(8) })
        raiz.addView(linha)
        raiz.addView(ui.botao("▣  Ler QR da etiqueta", primario = true).apply { setOnClickListener { abrirLeitor() } },
            LinearLayout.LayoutParams(-1, ui.dp(52)).apply { topMargin = ui.dp(8) })

        val emp = cfg.empresaNome.ifEmpty { "Empresa ${cfg.empresaId}" }
        txMsg = ui.texto("$emp · digite a OF ou leia a etiqueta.", 13.5f, p.text2)
        raiz.addView(txMsg, ui.lp(topo = 8, baixo = 4))

        lista = ui.coluna().apply { setPadding(0, 0, 0, ui.dp(24)) }
        cab = ui.coluna().apply { visibility = View.GONE }
        val conteudo = ui.coluna()
        conteudo.addView(cab, ui.lp(baixo = 10))
        conteudo.addView(lista)
        scroll = ScrollView(this).apply {
            isFillViewport = true
            addView(conteudo)
        }
        raiz.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f).apply { topMargin = ui.dp(4) })
        setContentView(raiz)
    }

    private fun mensagem(texto: String, cor: Int) {
        txMsg.setTextColor(cor)
        txMsg.text = texto
    }

    // ---- carga da OF ------------------------------------------------------------------------------
    private fun buscarDigitada() {
        val num = edOrdem.text.toString().filter { it.isDigit() }
        if (num.isEmpty()) {
            mensagem("Digite o número da OF.", p.redText)
            return
        }
        esconderTeclado(edOrdem)
        carregarOrdem(num, cfg.empresaId, null)
    }

    /** depois: chamado com a lista já desenhada (ex.: abrir o componente do QR). */
    private fun carregarOrdem(num: String, empresa: Int, depois: (() -> Unit)?) {
        if (ocupado) return
        ocupado = true
        mensagem("Carregando OF $num…", p.text2)
        thread {
            try {
                val j = api().ordem(num, empresa)
                runOnUiThread {
                    ocupado = false
                    mostrarOrdem(num, empresa, j)
                    depois?.invoke()
                }
            } catch (e: Exception) {
                runOnUiThread {
                    ocupado = false
                    bipErro()
                    mensagem(erroTexto(e), p.redText)
                }
            }
        }
    }

    private fun mostrarOrdem(num: String, empresa: Int, j: JSONObject) {
        val manterScroll = num == ordemAtual
        val y = scroll.scrollY
        ordemAtual = num
        empresaOrdem = empresa
        edOrdem.setText(num)
        consumoAtivo = j.optBoolean("consumoAtivo", true)
        val c = j.getJSONObject("cabecalho")
        ordemEncerrada = c.optInt("final") == 1
        val masc = c.optString("mascara").takeIf { it.isNotEmpty() && it != "null" }

        // cabeçalho da OF (cartão com borda de destaque, como o card da aba OF)
        cab.removeAllViews()
        cab.background = ui.fundo(p.card, 14, p.border)
        cab.setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(12))
        val topo = ui.linha()
        topo.addView(ui.texto("OF ${c.optString("numOrdem")}", 18f, p.heading, true), LinearLayout.LayoutParams(0, -2, 1f))
        topo.addView(chip(c.optString("tipoOrdem") + if (ordemEncerrada) " · encerrada" else "",
            if (ordemEncerrada) p.redText else p.accent, if (ordemEncerrada) p.redSoft else p.accentSoft))
        cab.addView(topo)
        cab.addView(ui.texto(c.optString("codItem"), 15f, p.text, true), ui.lp(topo = 4))
        cab.addView(ui.texto(c.optString("descricao") + (masc?.let { "\n$it" } ?: ""), 13f, p.text2))
        cab.addView(ui.texto("Qtde ${fmt.format(c.optDouble("qtde", 0.0))} · pendente ${fmt.format(c.optDouble("qtdePendente", 0.0))}",
            13f, p.text2), ui.lp(topo = 4))
        cab.visibility = View.VISIBLE

        val cols = j.getJSONArray("columns")
        val ix = HashMap<String, Int>()
        for (i in 0 until cols.length()) ix[cols.getString(i)] = i
        val rows = j.getJSONArray("rows")
        val novos = mutableListOf<Comp>()
        for (i in 0 until rows.length()) {
            val r = rows.getJSONArray(i)
            fun s(k: String) = r.opt(ix[k] ?: -1)?.takeIf { it != JSONObject.NULL }?.toString() ?: ""
            fun d(k: String) = s(k).toDoubleOrNull() ?: 0.0
            novos.add(
                Comp(
                    s("DEMANDA_ID").toDouble().toLong(), s("COD_ITEM"), s("DESC_TECNICA"), s("MASCARA"), s("ALMOX"),
                    d("QTDE"), d("QTDE_REQUIS"), d("QTDE_PENDENTE"), d("FINAL") == 1.0, d("ESTOQUE"), s("UM"),
                )
            )
        }
        comps = novos
        desenharLista()
        val faltam = comps.count { it.pend > 0 && !it.final }
        when {
            !consumoAtivo -> mensagem("Baixa desativada no servidor (só consulta).", p.redText)
            ordemEncerrada -> mensagem("OF encerrada: não aceita baixa.", p.redText)
            comps.isEmpty() -> mensagem("A OF não tem componentes.", p.text2)
            faltam == 0 -> mensagem("Todos os componentes já foram baixados.", p.green)
            else -> mensagem("$faltam de ${comps.size} componentes a baixar · toque em um para baixar.", p.text2)
        }
        if (manterScroll) scroll.post { scroll.scrollTo(0, y) }
    }

    private fun chip(t: String, cor: Int, fundo: Int) = ui.texto(t, 12f, cor, true).apply {
        background = ui.fundo(fundo, 20)
        setPadding(ui.dp(9), ui.dp(3), ui.dp(9), ui.dp(3))
    }

    private fun desenharLista() {
        lista.removeAllViews()
        for (c in comps) {
            val aberto = c.pend > 0 && !c.final
            val falta = aberto && c.estoque < c.pend
            val card = ui.coluna().apply {
                setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(12))
                background = ui.fundo(if (aberto) p.card else p.surface, 14, p.border)
                isClickable = true
                isFocusable = true
                setOnClickListener { abrirBaixa(c, null) }
            }
            if (falta) {
                // faixa vermelha à esquerda, como o .m-card.atrasada da página
                card.background = android.graphics.drawable.LayerDrawable(arrayOf(
                    ui.fundo(p.red, 14), ui.fundo(p.card, 14, p.border),
                )).apply { setLayerInset(1, ui.dp(4), 0, 0, 0) }
            }
            val topo = ui.linha()
            topo.addView(ui.texto(c.cod, 16.5f, if (aberto) p.heading else p.text2, true), LinearLayout.LayoutParams(0, -2, 1f))
            topo.addView(
                when {
                    !aberto -> chip("✓ baixado", p.green, p.greenSoft)
                    falta -> chip("estoque baixo", p.redText, p.redSoft)
                    else -> chip("a baixar", p.accent, p.accentSoft)
                }
            )
            card.addView(topo)
            card.addView(ui.texto(c.desc + if (c.masc.isNotEmpty()) "\n${c.masc}" else "", 13f, p.text2), ui.lp(topo = 2))
            // linha de números (como .m-est-linha)
            val nums = ui.linha()
            nums.addView(ui.texto("${fmt.format(c.pend)} ${c.um}", 19f, if (aberto) p.text else p.text2, true))
            nums.addView(ui.texto("  pendente de ${fmt.format(c.qtde)}", 13f, p.text2), LinearLayout.LayoutParams(0, -2, 1f))
            nums.addView(ui.texto("estoque ${fmt.format(c.estoque)}", 13f, if (falta) p.redText else p.text2, falta))
            card.addView(nums, ui.lp(topo = 6))
            lista.addView(card, ui.lp(baixo = 8))
        }
    }

    // ---- QR -----------------------------------------------------------------------------------------
    private fun abrirLeitor() {
        if (!cfg.completa) {
            startActivity(Intent(this, ConfigActivity::class.java))
            return
        }
        leitor.launch(
            ScanOptions()
                .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                .setPrompt("Aponte para o QR da etiqueta")
                .setBeepEnabled(true)
                .setOrientationLocked(false)
        )
    }

    private fun lerQr(qr: String) {
        if (ocupado) return
        ocupado = true
        mensagem("Consultando etiqueta…", p.text2)
        thread {
            try {
                val d = api().demanda(qr) // valida a assinatura e diz de qual OF/empresa é
                val num = d.getJSONObject("ordem").optString("numOrdem")
                val emp = d.optInt("empresaId", 1)
                val demId = d.getLong("demandaId")
                runOnUiThread {
                    ocupado = false
                    carregarOrdem(num, emp) {
                        val c = comps.firstOrNull { it.demandaId == demId }
                        if (c != null) abrirBaixa(c, qr) else mensagem("Componente da etiqueta não está mais na OF $num.", p.redText)
                    }
                }
            } catch (e: Exception) {
                runOnUiThread {
                    ocupado = false
                    bipErro()
                    mensagem(erroTexto(e), p.redText)
                }
            }
        }
    }

    // ---- prévia + baixa (diálogo no estilo do bottom sheet da página) ---------------------------------
    private fun novoDialogo(conteudo: View): Dialog = Dialog(this).apply {
        setContentView(conteudo)
        window?.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        window?.setLayout((resources.displayMetrics.widthPixels * 0.92).toInt(), ViewGroup.LayoutParams.WRAP_CONTENT)
    }

    private fun caixaDialogo() = ui.coluna(18).apply { background = ui.fundo(p.card, 20, p.border) }

    private fun aviso(titulo: String, texto: String) {
        val box = caixaDialogo()
        box.addView(ui.texto(titulo, 17f, p.heading, true))
        box.addView(ui.texto(texto, 15f, p.text), ui.lp(topo = 8))
        val dlg = novoDialogo(box)
        box.addView(ui.botao("OK").apply { setOnClickListener { dlg.dismiss() } }, ui.lp(topo = 16))
        dlg.show()
    }

    private fun info(rotulo: String, valor: String, cor: Int = p.text) = ui.coluna().apply {
        background = ui.fundo(p.surface, 10)
        setPadding(ui.dp(10), ui.dp(8), ui.dp(10), ui.dp(8))
        addView(ui.texto(rotulo, 12f, p.text2))
        addView(ui.texto(valor, 15f, cor, true))
    }

    private fun abrirBaixa(c: Comp, qr: String?) {
        if (!consumoAtivo || ordemEncerrada || c.final || c.pend <= 0) {
            bipErro()
            aviso(c.cod, "Não é possível baixar: " + when {
                !consumoAtivo -> "a baixa está desativada no servidor."
                ordemEncerrada -> "a OF está encerrada."
                else -> "o componente já foi baixado por inteiro."
            })
            return
        }
        val token = UUID.randomUUID().toString()
        val box = caixaDialogo()
        box.addView(ui.texto("OF $ordemAtual" + if (qr != null) " · lido pela etiqueta" else "", 13f, p.text2))
        box.addView(ui.texto(c.cod, 20f, p.heading, true), ui.lp(topo = 2))
        box.addView(ui.texto(c.desc + if (c.masc.isNotEmpty()) "\n${c.masc}" else "", 13.5f, p.text2))

        // grade 2x2 de números (como .m-info da página)
        val g1 = ui.linha()
        g1.addView(info("Pendente", "${fmt.format(c.pend)} ${c.um}", p.accent), LinearLayout.LayoutParams(0, -2, 1f))
        g1.addView(info("Estoque", "${fmt.format(c.estoque)} ${c.um}", if (c.estoque < c.pend) p.redText else p.text),
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = ui.dp(8) })
        val g2 = ui.linha()
        g2.addView(info("Total na OF", "${fmt.format(c.qtde)} ${c.um}"), LinearLayout.LayoutParams(0, -2, 1f))
        g2.addView(info("Já baixado", "${fmt.format(c.requis)} ${c.um}"),
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = ui.dp(8) })
        box.addView(g1, ui.lp(topo = 12))
        box.addView(g2, ui.lp(topo = 8))
        if (c.almox.isNotEmpty()) box.addView(ui.texto("Almoxarifado ${c.almox}", 12.5f, p.text2), ui.lp(topo = 8))

        box.addView(ui.texto("QUANTIDADE A BAIXAR", 12f, p.text2, true), ui.lp(topo = 14, baixo = 6))
        val ed = ui.campo("0", 24f).apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
            setText(numeroTexto(c.pend))
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            gravity = Gravity.CENTER
            setSelectAllOnFocus(true)
        }
        box.addView(ed)
        val erro = ui.texto("", 14f, p.redText)
        box.addView(erro, ui.lp(topo = 6))

        val botoes = ui.linha()
        val btCancelar = ui.botao("Cancelar")
        val btBaixar = ui.botao("Baixar", cor = p.green)
        botoes.addView(btCancelar, LinearLayout.LayoutParams(0, ui.dp(52), 1f))
        botoes.addView(btBaixar, LinearLayout.LayoutParams(0, ui.dp(52), 1.4f).apply { marginStart = ui.dp(10) })
        box.addView(botoes, ui.lp(topo = 8))

        val dlg = novoDialogo(box)
        btCancelar.setOnClickListener { dlg.dismiss() }
        btBaixar.setOnClickListener {
            val qtde = ed.text.toString().trim().replace(",", ".").toDoubleOrNull()
            when {
                qtde == null || qtde <= 0 -> erro.text = "Informe uma quantidade maior que zero."
                qtde > c.pend + 1e-9 -> erro.text = "Maior que o pendente (${fmt.format(c.pend)})."
                else -> {
                    erro.setTextColor(p.text2)
                    erro.text = "Gravando no ERP…"
                    btBaixar.isEnabled = false
                    btCancelar.isEnabled = false
                    dlg.setCancelable(false)
                    gravar(c, qtde, qr, token, onOk = { dlg.dismiss() }, onErro = { msg ->
                        erro.setTextColor(p.redText)
                        erro.text = msg
                        btBaixar.isEnabled = true // mesmo token: tentar de novo não duplica
                        btCancelar.isEnabled = true
                        dlg.setCancelable(true)
                    })
                }
            }
        }
        dlg.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
        dlg.show()
        ed.requestFocus()
    }

    private fun gravar(c: Comp, qtde: Double, qr: String?, token: String, onOk: () -> Unit, onErro: (String) -> Unit) {
        val num = ordemAtual ?: return
        val emp = empresaOrdem
        thread {
            try {
                val r = api().consumir(emp, c.demandaId, qtde, cfg.operador, qr, token)
                runOnUiThread {
                    onOk()
                    val txt = "✓ Baixado ${fmt.format(qtde)} ${c.um} de ${c.cod}" +
                        (if (r.optBoolean("repetido")) " (já estava gravado)" else "") +
                        " · lançamento ${r.optString("lcto")}"
                    Toast.makeText(this, txt, Toast.LENGTH_SHORT).show()
                    carregarOrdem(num, emp) { mensagem(txt, p.green) }
                }
            } catch (e: Exception) {
                runOnUiThread {
                    bipErro()
                    onErro(erroTexto(e))
                }
            }
        }
    }

    private fun erroTexto(e: Exception): String = when (e) {
        is ApiErro -> if (e.status == 401) "Senha recusada. Confira em Configurar." else (e.message ?: "Erro ${e.status}")
        is java.net.SocketTimeoutException -> "O servidor demorou para responder. Confira a lista antes de repetir."
        is java.io.IOException -> "Sem conexão com o servidor (${cfg.servidor}). O celular está no Wi-Fi da empresa?"
        else -> e.message ?: e.javaClass.simpleName
    }

    private fun numeroTexto(v: Double): String =
        if (v == Math.floor(v)) v.toLong().toString() else String.format(Locale.US, "%.3f", v).trimEnd('0').trimEnd('.')

    private fun bipErro() {
        try {
            ToneGenerator(AudioManager.STREAM_NOTIFICATION, 80).startTone(ToneGenerator.TONE_PROP_NACK, 250)
        } catch (_: Exception) {
        }
    }
}
