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
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import org.json.JSONObject
import java.text.NumberFormat
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.concurrent.thread

/**
 * Baixa de componentes da OF (requisição 110 no ERP, a mesma regra da tela "Consumo de Componentes").
 *  - digitar a OF -> lista dos componentes -> tocar em um -> prévia com quantidade editável -> Baixar;
 *  - "Vários": marcar componentes (ou Todos) e baixar o pendente de cada um de uma vez (como o site);
 *  - Ler QR: abre o componente da etiqueta; depois de Baixar a câmera reabre sozinha (leitura em sequência).
 * Baixar NÃO espera o ERP: entra numa fila em segundo plano, gravada uma por vez (como o site faz com várias
 * marcadas); o cartão mostra na fila / gravando / baixado / erro. Cada baixa tem seu token: tocar num cartão com
 * erro tenta de novo com o mesmo token, então não duplica se a primeira tentativa chegou a gravar.
 * A empresa da busca por número é a de Configurar; a do QR é a gravada na etiqueta.
 * Visual: mesma paleta e cartões da versão de celular (Paleta/Ui em Ui.kt).
 */
class BaixaActivity : AppCompatActivity() {

    private data class Comp(
        val demandaId: Long, val cod: String, val desc: String, val masc: String, val almox: String,
        val qtde: Double, val requis: Double, val pend: Double, val final: Boolean, val estoque: Double, val um: String,
    )

    /** Uma baixa na fila. estado: fila | gravando | ok | erro. */
    private class Job(
        val c: Comp, val ordem: String, val empresa: Int, val qtde: Double, val qr: String?, val token: String,
        var estado: String = "fila", var msg: String = "", var pendDepois: Double? = null,
    )

    private lateinit var cfg: Config
    private lateinit var ui: Ui
    private val p get() = ui.p
    private lateinit var edOrdem: android.widget.EditText
    private lateinit var txMsg: TextView
    private lateinit var cab: LinearLayout
    private lateinit var lista: LinearLayout
    private lateinit var scroll: ScrollView
    private lateinit var barraSel: LinearLayout
    private lateinit var btBaixarSel: TextView
    private lateinit var btVarios: TextView

    private var ordemAtual: String? = null
    private var empresaOrdem = 1
    private var ordemEncerrada = false
    private var consumoAtivo = true
    private var comps = listOf<Comp>()
    private var carregando = false
    private var cargaId = 0

    // fila de gravação: uma thread só, na ordem em que o operador tocou em Baixar
    private val executor = Executors.newSingleThreadExecutor()
    private val jobs = LinkedHashMap<Long, Job>() // última baixa de cada demanda (só mexer na thread de UI)
    private var destruida = false

    // busca dentro da OF (lupa no cartão da OF): filtra os cartões por código/descrição/máscara
    private lateinit var boxFiltro: LinearLayout
    private lateinit var edFiltro: android.widget.EditText
    private var filtro = ""

    private var modoSel = false
    private val selecionados = LinkedHashSet<Long>()
    private var modoQr = false // a última ação foi uma leitura de QR: depois de baixar, reabre a câmera

    private val fmt: NumberFormat = NumberFormat.getNumberInstance(Locale("pt", "BR")).apply { maximumFractionDigits = 3 }

    private val leitor = registerForActivityResult(ScanContract()) { r ->
        val t = r.contents
        if (t == null) modoQr = false // voltou da câmera sem ler: sai da leitura em sequência
        else lerQr(t.trim())
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        cfg = Config(this)
        ui = Ui(this, Paleta.de(this))
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        pintarBarras(p, "Baixa de componentes")
        montarTela()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = sair()
        })
    }

    override fun onDestroy() {
        destruida = true
        executor.shutdown() // as baixas já na fila terminam; só não chegam mais na tela
        super.onDestroy()
    }

    override fun onSupportNavigateUp(): Boolean {
        sair()
        return true
    }

    private fun pendentes() = jobs.values.count { it.estado == "fila" || it.estado == "gravando" }

    private fun sair() {
        when {
            modoSel -> sairSelecao()
            pendentes() > 0 -> confirmar("Ainda gravando", "Há ${pendentes()} baixa(s) gravando no ERP. Elas terminam mesmo " +
                "saindo, mas você não verá o resultado aqui. Sair assim mesmo?", "Sair") { finish() }
            else -> finish()
        }
    }

    override fun onResume() {
        super.onResume()
        if (!cfg.completa) { startActivity(Intent(this, ConfigActivity::class.java)); return }
        // o login do Focco é pedido ao entrar na tela; cancelar volta para o painel
        if (!SessaoFocco.valida && !loginAberto) {
            loginAberto = true
            comLogin({ loginAberto = false; finish() }) { loginAberto = false }
        }
    }

    private var loginAberto = false

    private fun api() = Api(cfg.servidor)

    // ---- tela -----------------------------------------------------------------------------------------
    private fun montarTela() {
        val raiz = ui.coluna().apply {
            setBackgroundColor(p.bg)
            setPadding(ui.dp(12), ui.dp(12), ui.dp(12), 0)
        }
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

        val linha2 = ui.linha()
        linha2.addView(ui.botao("▣  Ler QR da etiqueta", primario = true).apply { setOnClickListener { abrirLeitor() } },
            LinearLayout.LayoutParams(0, ui.dp(52), 1f))
        btVarios = ui.botao("Vários").apply { setOnClickListener { if (modoSel) sairSelecao() else entrarSelecao() } }
        linha2.addView(btVarios, LinearLayout.LayoutParams(-2, ui.dp(52)).apply { marginStart = ui.dp(8) })
        raiz.addView(linha2, ui.lp(topo = 8))

        val emp = cfg.empresaNome.ifEmpty { "Empresa ${cfg.empresaId}" }
        txMsg = ui.texto("$emp · digite a OF ou leia a etiqueta.", 13.5f, p.text2)
        raiz.addView(txMsg, ui.lp(topo = 8, baixo = 4))

        lista = ui.coluna().apply { setPadding(0, 0, 0, ui.dp(24)) }
        cab = ui.coluna().apply { visibility = View.GONE }
        edFiltro = ui.campo("Filtrar: código ou descrição").apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            imeOptions = EditorInfo.IME_ACTION_DONE
            addTextChangedListener(object : android.text.TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun afterTextChanged(s: android.text.Editable?) {
                    filtro = normalizar(s?.toString() ?: "")
                    desenharLista()
                }
            })
            setOnEditorActionListener { v, _, _ -> esconderTeclado(v); true }
        }
        boxFiltro = ui.linha().apply { visibility = View.GONE }
        boxFiltro.addView(edFiltro, LinearLayout.LayoutParams(0, -2, 1f))
        boxFiltro.addView(ui.botao("✕").apply { setOnClickListener { fecharFiltro() } },
            LinearLayout.LayoutParams(ui.dp(52), ui.dp(52)).apply { marginStart = ui.dp(8) })

        val conteudo = ui.coluna()
        conteudo.addView(boxFiltro, ui.lp(baixo = 10))
        conteudo.addView(cab, ui.lp(baixo = 10))
        conteudo.addView(lista)
        scroll = ScrollView(this).apply {
            isFillViewport = true
            addView(conteudo)
        }
        raiz.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f).apply { topMargin = ui.dp(4) })

        // barra do modo "Vários" (fica embaixo da lista)
        barraSel = ui.linha().apply {
            visibility = View.GONE
            setPadding(0, ui.dp(8), 0, ui.dp(10))
        }
        barraSel.addView(ui.botao("Todos").apply { setOnClickListener { selecionarTodos() } }, LinearLayout.LayoutParams(-2, ui.dp(52)))
        btBaixarSel = ui.botao("Baixar 0", cor = p.green).apply { setOnClickListener { baixarSelecionados() } }
        barraSel.addView(btBaixarSel, LinearLayout.LayoutParams(0, ui.dp(52), 1f).apply { marginStart = ui.dp(8) })
        raiz.addView(barraSel)
        setContentView(raiz)
    }

    private fun mensagem(texto: String, cor: Int) {
        txMsg.setTextColor(cor)
        txMsg.text = texto
    }

    /** Mensagem padrão da OF na tela (com o andamento da fila). */
    private fun resumo() {
        if (ordemAtual == null) return
        val g = jobs.values.count { it.estado == "fila" || it.estado == "gravando" }
        val e = jobs.values.count { it.estado == "erro" }
        val faltam = comps.count { aberto(it) }
        val fila = buildString {
            if (g > 0) append("gravando $g · ")
            if (e > 0) append("$e com erro · ")
        }
        when {
            !consumoAtivo -> mensagem("Baixa desativada no servidor (só consulta).", p.redText)
            ordemEncerrada -> mensagem("OF encerrada: não aceita baixa.", p.redText)
            comps.isEmpty() -> mensagem("A OF não tem componentes.", p.text2)
            modoSel -> mensagem("${fila}toque nos componentes para marcar.", if (e > 0) p.redText else p.text2)
            faltam == 0 && g == 0 -> mensagem("${fila}todos os componentes já foram baixados.", if (e > 0) p.redText else p.green)
            else -> mensagem("${fila}$faltam de ${comps.size} a baixar · toque em um para baixar.", if (e > 0) p.redText else p.text2)
        }
    }

    // ---- carga da OF ------------------------------------------------------------------------------
    private fun buscarDigitada() {
        val num = edOrdem.text.toString().filter { it.isDigit() }
        if (num.isEmpty()) {
            mensagem("Digite o número da OF.", p.redText)
            return
        }
        esconderTeclado(edOrdem)
        modoQr = false
        carregarOrdem(num, cfg.empresaId, silencioso = false, depois = null)
    }

    /** silencioso: recarga depois das baixas (não pisca "Carregando", mantém a rolagem). */
    private fun carregarOrdem(num: String, empresa: Int, silencioso: Boolean, depois: (() -> Unit)?) {
        if (silencioso && carregando) return // já tem uma carga indo: ela traz o dado novo
        val meu = ++cargaId // só a carga mais recente desenha (busca nova vence a recarga silenciosa)
        carregando = true
        if (!silencioso) mensagem("Carregando OF $num…", p.text2)
        thread {
            try {
                val j = api().ordem(num, empresa)
                runOnUiThread {
                    if (meu != cargaId) return@runOnUiThread
                    carregando = false
                    if (destruida) return@runOnUiThread
                    if (silencioso && num != ordemAtual) return@runOnUiThread // operador já foi para outra OF
                    mostrarOrdem(num, empresa, j)
                    depois?.invoke()
                }
            } catch (e: Exception) {
                runOnUiThread {
                    if (meu != cargaId) return@runOnUiThread
                    carregando = false
                    if (destruida || silencioso) return@runOnUiThread
                    bipErro()
                    mensagem(erroTexto(e), p.redText)
                    if (modoQr) reabrirLeitor()
                }
            }
        }
    }

    private fun mostrarOrdem(num: String, empresa: Int, j: JSONObject) {
        val mesma = num == ordemAtual
        val y = scroll.scrollY
        if (!mesma) {
            selecionados.clear()
            if (modoSel) sairSelecao()
            fecharFiltro() // OF nova: começa sem filtro
        }
        ordemAtual = num
        empresaOrdem = empresa
        edOrdem.setText(num)
        consumoAtivo = j.optBoolean("consumoAtivo", true)
        val c = j.getJSONObject("cabecalho")
        ordemEncerrada = c.optInt("final") == 1
        val masc = c.optString("mascara").takeIf { it.isNotEmpty() && it != "null" }

        cab.removeAllViews()
        cab.background = ui.fundo(p.card, 14, p.border)
        cab.setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(12))
        val topo = ui.linha()
        topo.addView(ui.texto("OF ${c.optString("numOrdem")}", 18f, p.heading, true), LinearLayout.LayoutParams(0, -2, 1f))
        // lupa: abre/fecha a busca de componente (ocupa só um ícone até ser usada)
        topo.addView(android.widget.ImageView(this).apply {
            setImageResource(android.R.drawable.ic_menu_search)
            setColorFilter(p.text2)
            contentDescription = "Buscar componente"
            setPadding(ui.dp(8), ui.dp(4), ui.dp(8), ui.dp(4))
            background = ui.fundo(p.surface, 20)
            setOnClickListener { if (boxFiltro.visibility == View.VISIBLE) fecharFiltro() else abrirFiltro() }
        }, LinearLayout.LayoutParams(ui.dp(44), ui.dp(34)).apply { marginEnd = ui.dp(8) })
        topo.addView(chip(c.optString("tipoOrdem") + if (ordemEncerrada) " · encerrada" else "",
            if (ordemEncerrada) p.redText else p.accent, if (ordemEncerrada) p.redSoft else p.accentSoft))
        cab.addView(topo)
        cab.addView(ui.texto(c.optString("codItem"), 15f, p.text, true), ui.lp(topo = 4))
        cab.addView(ui.texto(c.optString("descricao") + (masc?.let { "\n$it" } ?: ""), 13f, p.text2))
        cab.addView(ui.texto("Qtde ${fmt.format(c.optDouble("qtde", 0.0))} · pendente ${fmt.format(c.optDouble("qtdePendente", 0.0))}",
            13f, p.text2), ui.lp(topo = 4))
        cab.visibility = if (boxFiltro.visibility == View.VISIBLE) View.GONE else View.VISIBLE // busca aberta: fica escondido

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
        // baixas concluídas desta OF já estão no dado novo: o cartão volta ao normal (erros continuam visíveis)
        jobs.values.removeAll { it.estado == "ok" && it.ordem == num }
        desenharLista()
        resumo()
        if (mesma) scroll.post { scroll.scrollTo(0, y) }
    }

    private fun chip(t: String, cor: Int, fundo: Int) = ui.texto(t, 12f, cor, true).apply {
        background = ui.fundo(fundo, 20)
        setPadding(ui.dp(9), ui.dp(3), ui.dp(9), ui.dp(3))
    }

    private fun aberto(c: Comp) = c.pend > 0 && !c.final

    // ---- busca na OF ----------------------------------------------------------------------------------
    private fun normalizar(s: String) = java.text.Normalizer.normalize(s, java.text.Normalizer.Form.NFD)
        .replace(Regex("\\p{M}+"), "").uppercase(Locale.ROOT).trim()

    private fun casa(c: Comp) = filtro.isEmpty() || normalizar("${c.cod} ${c.desc} ${c.masc}").contains(filtro)

    private fun visiveis() = comps.filter { casa(it) }

    // com a busca aberta o cartão da OF some: assim os resultados ficam visíveis mesmo com o teclado aberto
    private fun abrirFiltro() {
        boxFiltro.visibility = View.VISIBLE
        cab.visibility = View.GONE
        scroll.scrollTo(0, 0)
        edFiltro.requestFocus()
        (getSystemService(INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager)
            .showSoftInput(edFiltro, android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT)
    }

    private fun fecharFiltro() {
        if (!::boxFiltro.isInitialized) return
        if (edFiltro.text.isNotEmpty()) edFiltro.setText("") // dispara o redesenho sem filtro
        filtro = ""
        boxFiltro.visibility = View.GONE
        if (ordemAtual != null) cab.visibility = View.VISIBLE
        esconderTeclado(edFiltro)
    }

    private fun desenharLista() {
        lista.removeAllViews()
        val mostrar = visiveis()
        if (filtro.isNotEmpty() && mostrar.isEmpty()) {
            lista.addView(ui.texto("Nenhum componente com \"${edFiltro.text}\" nesta OF.", 14f, p.text2).apply {
                gravity = Gravity.CENTER
                setPadding(0, ui.dp(24), 0, ui.dp(24))
            })
        }
        for (c in mostrar) {
            val job = jobs[c.demandaId]?.takeIf { it.ordem == ordemAtual }
            val ocupado = job != null && (job.estado == "fila" || job.estado == "gravando")
            val baixadoAgora = job?.estado == "ok"
            val ab = aberto(c) && !baixadoAgora
            val falta = ab && !ocupado && c.estoque < c.pend
            val marcado = modoSel && c.demandaId in selecionados
            val card = ui.coluna().apply {
                setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(12))
                background = when {
                    marcado -> ui.fundo(p.accentSoft, 14, p.accent, 2)
                    falta || job?.estado == "erro" -> android.graphics.drawable.LayerDrawable(arrayOf(
                        ui.fundo(p.red, 14), ui.fundo(p.card, 14, p.border),
                    )).apply { setLayerInset(1, ui.dp(4), 0, 0, 0) }
                    else -> ui.fundo(if (ab || ocupado) p.card else p.surface, 14, p.border)
                }
                isClickable = true
                isFocusable = true
                setOnClickListener { tocarCartao(c) }
            }
            val topo = ui.linha()
            val prefixo = if (modoSel && ab && !ocupado) (if (marcado) "☑  " else "☐  ") else ""
            topo.addView(ui.texto(prefixo + c.cod, 16.5f, if (ab || ocupado) p.heading else p.text2, true),
                LinearLayout.LayoutParams(0, -2, 1f))
            topo.addView(
                when {
                    job?.estado == "fila" -> chip("na fila", p.yellowText, p.surface)
                    job?.estado == "gravando" -> chip("gravando…", p.yellowText, p.surface)
                    job?.estado == "erro" -> chip("erro · tocar p/ repetir", p.redText, p.redSoft)
                    baixadoAgora || !aberto(c) -> chip("✓ baixado", p.green, p.greenSoft)
                    falta -> chip("estoque baixo", p.redText, p.redSoft)
                    else -> chip("a baixar", p.accent, p.accentSoft)
                }
            )
            card.addView(topo)
            card.addView(ui.texto(c.desc + if (c.masc.isNotEmpty()) "\n${c.masc}" else "", 13f, p.text2), ui.lp(topo = 2))
            val pendMostrado = job?.pendDepois ?: c.pend
            val nums = ui.linha()
            nums.addView(ui.texto("${fmt.format(pendMostrado)} ${c.um}", 19f, if (ab || ocupado) p.text else p.text2, true))
            nums.addView(ui.texto("  pendente de ${fmt.format(c.qtde)}", 13f, p.text2), LinearLayout.LayoutParams(0, -2, 1f))
            nums.addView(ui.texto("estoque ${fmt.format(c.estoque)}", 13f, if (falta) p.redText else p.text2, falta))
            card.addView(nums, ui.lp(topo = 6))
            if (job != null && job.estado != "ok") {
                val t = when (job.estado) {
                    "erro" -> "Não baixou ${fmt.format(job.qtde)} ${c.um}: ${job.msg}"
                    else -> "Baixando ${fmt.format(job.qtde)} ${c.um}…"
                }
                card.addView(ui.texto(t, 13f, if (job.estado == "erro") p.redText else p.yellowText, job.estado == "erro"), ui.lp(topo = 6))
            }
            lista.addView(card, ui.lp(baixo = 8))
        }
    }

    private fun tocarCartao(c: Comp) {
        val job = jobs[c.demandaId]?.takeIf { it.ordem == ordemAtual }
        if (modoSel) {
            if (!aberto(c) || job?.estado == "fila" || job?.estado == "gravando" || job?.estado == "ok") return
            if (!selecionados.remove(c.demandaId)) selecionados.add(c.demandaId)
            atualizarBarraSel()
            desenharLista()
            return
        }
        modoQr = false
        abrirBaixa(c, null, job?.takeIf { it.estado == "erro" })
    }

    // ---- modo "Vários" --------------------------------------------------------------------------------
    // "Todos" respeita a busca: com filtro ativo, marca só os componentes que aparecem
    private fun selecionaveis() = visiveis().filter { c ->
        val e = jobs[c.demandaId]?.takeIf { it.ordem == ordemAtual }?.estado
        aberto(c) && e != "fila" && e != "gravando" && e != "ok"
    }

    private fun entrarSelecao() {
        if (ordemAtual == null || comps.isEmpty()) return mensagem("Busque uma OF primeiro.", p.redText)
        if (!consumoAtivo || ordemEncerrada) return resumo()
        modoSel = true
        selecionados.clear()
        btVarios.text = "Cancelar"
        barraSel.visibility = View.VISIBLE
        atualizarBarraSel()
        desenharLista()
        resumo()
    }

    private fun sairSelecao() {
        modoSel = false
        selecionados.clear()
        btVarios.text = "Vários"
        barraSel.visibility = View.GONE
        desenharLista()
        resumo()
    }

    private fun selecionarTodos() {
        val todos = selecionaveis().map { it.demandaId }
        if (selecionados.containsAll(todos)) selecionados.clear() else selecionados.addAll(todos)
        atualizarBarraSel()
        desenharLista()
    }

    private fun atualizarBarraSel() {
        btBaixarSel.text = "Baixar ${selecionados.size} selecionado(s)"
        btBaixarSel.isEnabled = selecionados.isNotEmpty()
        btBaixarSel.alpha = if (selecionados.isEmpty()) 0.5f else 1f
    }

    private fun baixarSelecionados() {
        val escolhidos = comps.filter { it.demandaId in selecionados }
        if (escolhidos.isEmpty()) return
        val semEstoque = escolhidos.count { it.estoque < it.pend }
        confirmar(
            "Baixar ${escolhidos.size} componente(s)",
            "Cada um com a quantidade pendente toda, na OF $ordemAtual." +
                (if (semEstoque > 0) "\n\n$semEstoque sem estoque suficiente: o ERP deve recusar esses." else "") +
                "\n\nPara baixar parcial, toque no componente fora do modo Vários.",
            "Baixar",
        ) {
            comLogin {
                escolhidos.forEach { enfileirar(it, it.pend, null, UUID.randomUUID().toString()) }
                sairSelecao()
            }
        }
    }

    // ---- QR -----------------------------------------------------------------------------------------
    private fun abrirLeitor() {
        if (!cfg.completa) {
            startActivity(Intent(this, ConfigActivity::class.java))
            return
        }
        if (modoSel) sairSelecao()
        leitor.launch(
            ScanOptions()
                .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                .setPrompt("Aponte para o QR da etiqueta · voltar para sair")
                .setBeepEnabled(true)
                .setOrientationLocked(false)
        )
    }

    /** Leitura em sequência: depois de cada etiqueta, volta para a câmera. */
    private fun reabrirLeitor() {
        if (modoQr && !destruida) lista.postDelayed({ if (modoQr && !isFinishing) abrirLeitor() }, 350)
    }

    private fun lerQr(qr: String) {
        modoQr = true
        mensagem("Consultando etiqueta…", p.text2)
        thread {
            try {
                val d = api().demanda(qr) // valida a assinatura e diz de qual OF/empresa é (situação atual)
                val num = d.getJSONObject("ordem").optString("numOrdem")
                val emp = d.optInt("empresaId", 1)
                val demId = d.getLong("demandaId")
                runOnUiThread {
                    if (destruida) return@runOnUiThread
                    if (num == ordemAtual && comps.any { it.demandaId == demId }) {
                        // mesma OF já na tela: não recarrega a lista inteira, só usa a situação atual do componente
                        val velho = comps.first { it.demandaId == demId }
                        val novo = velho.copy(
                            pend = d.optDouble("qtdePendente", velho.pend), requis = d.optDouble("qtdeRequisitada", velho.requis),
                            estoque = d.optDouble("estoque", velho.estoque), final = d.optInt("final") == 1,
                        )
                        comps = comps.map { if (it.demandaId == demId) novo else it }
                        desenharLista()
                        resumo()
                        abrirBaixa(novo, qr, null)
                    } else {
                        carregarOrdem(num, emp, silencioso = false) {
                            val c = comps.firstOrNull { it.demandaId == demId }
                            if (c != null) abrirBaixa(c, qr, null)
                            else { mensagem("Componente da etiqueta não está mais na OF $num.", p.redText); reabrirLeitor() }
                        }
                    }
                }
            } catch (e: Exception) {
                runOnUiThread {
                    if (destruida) return@runOnUiThread
                    bipErro()
                    aviso("Etiqueta", erroTexto(e)) { reabrirLeitor() }
                }
            }
        }
    }

    // ---- login do Focco (só para gravar) ------------------------------------------------------------------
    /** Roda `acao` se há sessão do Focco válida; senão pede usuário e senha antes. Cancelar o login não roda a ação. */
    private fun comLogin(aoCancelar: (() -> Unit)? = null, acao: () -> Unit) {
        if (SessaoFocco.valida) { acao(); return }
        val box = caixaDialogo()
        box.addView(ui.texto("Login do Focco", 17f, p.heading, true))
        box.addView(ui.texto("Para baixar, entre com seu usuário e senha do FoccoERP. O login vai no movimento do ERP.", 14f, p.text2), ui.lp(topo = 6))
        val edUsuario = ui.campo("Usuário").apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS
            filters = arrayOf(android.text.InputFilter.LengthFilter(20))
            setText(cfg.ultimoLogin)
        }
        val edSenha = ui.campo("Senha").apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            imeOptions = EditorInfo.IME_ACTION_DONE
            filters = arrayOf(android.text.InputFilter.LengthFilter(100))
        }
        box.addView(edUsuario, ui.lp(topo = 12))
        box.addView(edSenha, ui.lp(topo = 8))
        val erro = ui.texto("", 14f, p.redText)
        box.addView(erro, ui.lp(topo = 6))
        val botoes = ui.linha()
        val btCancelar = ui.botao("Cancelar")
        val btEntrar = ui.botao("Entrar", cor = p.green)
        botoes.addView(btCancelar, LinearLayout.LayoutParams(0, ui.dp(52), 1f))
        botoes.addView(btEntrar, LinearLayout.LayoutParams(0, ui.dp(52), 1.4f).apply { marginStart = ui.dp(10) })
        box.addView(botoes, ui.lp(topo = 8))
        val dlg = novoDialogo(box)
        btCancelar.setOnClickListener { dlg.cancel() }
        dlg.setOnCancelListener { modoQr = false; aoCancelar?.invoke() }

        fun entrar() {
            val usuario = edUsuario.text.toString().trim()
            val senha = edSenha.text.toString()
            if (usuario.isEmpty() || senha.isEmpty()) { erro.text = "Informe usuário e senha."; return }
            btEntrar.isEnabled = false
            erro.setTextColor(p.text2)
            erro.text = "Conferindo no Focco…"
            SessaoFocco.limpar() // token vencido não pode mascarar "senha incorreta" como "sessão expirou"
            thread {
                try {
                    val r = api().login(usuario, senha)
                    runOnUiThread {
                        SessaoFocco.abrir(r)
                        cfg.ultimoLogin = SessaoFocco.login
                        dlg.dismiss()
                        acao()
                    }
                } catch (e: Exception) {
                    runOnUiThread {
                        erro.setTextColor(p.redText)
                        erro.text = erroTexto(e)
                        edSenha.setText("")
                        btEntrar.isEnabled = true
                    }
                }
            }
        }
        btEntrar.setOnClickListener { entrar() }
        edSenha.setOnEditorActionListener { _, a, _ -> if (a == EditorInfo.IME_ACTION_DONE) { entrar(); true } else false }
        dlg.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
        dlg.show()
        if (edUsuario.text.isEmpty()) edUsuario.requestFocus() else edSenha.requestFocus()
    }

    // ---- diálogos (no estilo do bottom sheet da página) ---------------------------------------------
    private fun novoDialogo(conteudo: View): Dialog = Dialog(this).apply {
        setContentView(conteudo)
        window?.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        window?.setLayout((resources.displayMetrics.widthPixels * 0.92).toInt(), ViewGroup.LayoutParams.WRAP_CONTENT)
    }

    private fun caixaDialogo() = ui.coluna(18).apply { background = ui.fundo(p.card, 20, p.border) }

    private fun aviso(titulo: String, texto: String, depois: (() -> Unit)? = null) {
        val box = caixaDialogo()
        box.addView(ui.texto(titulo, 17f, p.heading, true))
        box.addView(ui.texto(texto, 15f, p.text), ui.lp(topo = 8))
        val dlg = novoDialogo(box)
        box.addView(ui.botao("OK").apply { setOnClickListener { dlg.dismiss() } }, ui.lp(topo = 16))
        dlg.setOnDismissListener { depois?.invoke() }
        dlg.show()
    }

    private fun confirmar(titulo: String, texto: String, rotuloOk: String, aoConfirmar: () -> Unit) {
        val box = caixaDialogo()
        box.addView(ui.texto(titulo, 17f, p.heading, true))
        box.addView(ui.texto(texto, 15f, p.text), ui.lp(topo = 8))
        val dlg = novoDialogo(box)
        val botoes = ui.linha()
        botoes.addView(ui.botao("Voltar").apply { setOnClickListener { dlg.dismiss() } }, LinearLayout.LayoutParams(0, ui.dp(52), 1f))
        botoes.addView(ui.botao(rotuloOk, cor = p.green).apply { setOnClickListener { dlg.dismiss(); aoConfirmar() } },
            LinearLayout.LayoutParams(0, ui.dp(52), 1.3f).apply { marginStart = ui.dp(10) })
        box.addView(botoes, ui.lp(topo = 16))
        dlg.show()
    }

    private fun info(rotulo: String, valor: String, cor: Int = p.text) = ui.coluna().apply {
        background = ui.fundo(p.surface, 10)
        setPadding(ui.dp(10), ui.dp(8), ui.dp(10), ui.dp(8))
        addView(ui.texto(rotulo, 12f, p.text2))
        addView(ui.texto(valor, 15f, cor, true))
    }

    /** repetir != null: baixa que deu erro; reabre com a mesma quantidade e o MESMO token (não duplica). */
    private fun abrirBaixa(c: Comp, qr: String?, repetir: Job?) {
        val job = jobs[c.demandaId]?.takeIf { it.ordem == ordemAtual }
        if (job != null && (job.estado == "fila" || job.estado == "gravando")) {
            aviso(c.cod, "Esta baixa já está gravando (${fmt.format(job.qtde)} ${c.um}). Aguarde o resultado no cartão.") { reabrirLeitor() }
            return
        }
        if (repetir == null && (!consumoAtivo || ordemEncerrada || c.final || c.pend <= 0 || job?.estado == "ok")) {
            bipErro()
            aviso(c.cod, "Não é possível baixar: " + when {
                !consumoAtivo -> "a baixa está desativada no servidor."
                ordemEncerrada -> "a OF está encerrada."
                else -> "o componente já foi baixado por inteiro."
            }) { reabrirLeitor() }
            return
        }
        val token = repetir?.token ?: UUID.randomUUID().toString()
        val box = caixaDialogo()
        box.addView(ui.texto("OF $ordemAtual" + if (qr != null) " · lido pela etiqueta" else "", 13f, p.text2))
        box.addView(ui.texto(c.cod, 20f, p.heading, true), ui.lp(topo = 2))
        box.addView(ui.texto(c.desc + if (c.masc.isNotEmpty()) "\n${c.masc}" else "", 13.5f, p.text2))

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
            setText(numeroTexto(repetir?.qtde ?: c.pend))
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            gravity = Gravity.CENTER
            setSelectAllOnFocus(true)
            // repetição: a quantidade fica travada, senão o mesmo token valeria para outra quantidade
            isEnabled = repetir == null
        }
        box.addView(ed)
        val erro = ui.texto(repetir?.let { "Última tentativa: ${it.msg}" } ?: "", 14f, p.redText)
        box.addView(erro, ui.lp(topo = 6))

        val botoes = ui.linha()
        val btCancelar = ui.botao(if (repetir != null) "Descartar" else "Cancelar")
        val btBaixar = ui.botao(if (repetir != null) "Tentar de novo" else "Baixar", cor = p.green)
        botoes.addView(btCancelar, LinearLayout.LayoutParams(0, ui.dp(52), 1f))
        botoes.addView(btBaixar, LinearLayout.LayoutParams(0, ui.dp(52), 1.4f).apply { marginStart = ui.dp(10) })
        box.addView(botoes, ui.lp(topo = 8))

        val dlg = novoDialogo(box)
        btCancelar.setOnClickListener {
            if (repetir != null) { // descarta o erro: o cartão volta ao normal
                jobs.remove(c.demandaId)
                desenharLista()
                resumo()
            }
            modoQr = false // cancelou: sai da leitura em sequência
            dlg.dismiss()
        }
        btBaixar.setOnClickListener {
            val qtde = ed.text.toString().trim().replace(",", ".").toDoubleOrNull()
            when {
                qtde == null || qtde <= 0 -> erro.text = "Informe uma quantidade maior que zero."
                repetir == null && qtde > c.pend + 1e-9 -> erro.text = "Maior que o pendente (${fmt.format(c.pend)})."
                else -> comLogin { // sem login, o diálogo da baixa continua aberto
                    dlg.dismiss()
                    enfileirar(c, qtde, qr ?: repetir?.qr, token)
                    reabrirLeitor() // veio do QR: já volta para a câmera
                }
            }
        }
        dlg.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
        dlg.show()
        if (repetir == null) ed.requestFocus()
    }

    // ---- fila de gravação -------------------------------------------------------------------------------
    private fun enfileirar(c: Comp, qtde: Double, qr: String?, token: String) {
        val num = ordemAtual ?: return
        val job = Job(c, num, empresaOrdem, qtde, qr, token)
        jobs[c.demandaId] = job
        desenharLista()
        resumo()
        executor.execute { gravar(job) }
    }

    /** Roda na thread da fila (uma baixa por vez). */
    private fun gravar(job: Job) {
        runOnUiThread { job.estado = "gravando"; if (!destruida) { desenharLista(); resumo() } }
        val c = job.c
        try {
            val r = api().consumir(job.empresa, c.demandaId, job.qtde, job.qr, job.token)
            runOnUiThread {
                job.estado = "ok"
                job.pendDepois = r.optDouble("qtdePendente", c.pend - job.qtde)
                if (destruida) return@runOnUiThread
                Toast.makeText(this, "✓ ${c.cod}: ${fmt.format(job.qtde)} ${c.um} · lanç. ${r.optString("lcto")}", Toast.LENGTH_SHORT).show()
                desenharLista()
                resumo()
                // fila vazia: recarrega a OF uma vez (estoque/pendente atualizados de todos de uma vez)
                if (pendentes() == 0 && job.ordem == ordemAtual) carregarOrdem(job.ordem, job.empresa, silencioso = true, depois = null)
            }
        } catch (e: Exception) {
            val msg = erroTexto(e)
            runOnUiThread {
                job.estado = "erro"
                job.msg = msg
                if (destruida) return@runOnUiThread
                bipErro()
                Toast.makeText(this, "✗ ${c.cod}: $msg", Toast.LENGTH_LONG).show()
                desenharLista()
                resumo()
            }
        }
    }

    private fun erroTexto(e: Exception): String = when (e) {
        is ApiErro -> when {
            // 401 no login = usuário/senha errados (mensagem do servidor); 401 na baixa = sessão do Focco expirada
            e.status == 401 && SessaoFocco.token.isNotEmpty() -> { SessaoFocco.limpar(); "Sessão do Focco expirou. Toque no cartão para tentar de novo e faça login." }
            else -> e.message ?: "Erro ${e.status}"
        }
        is java.net.SocketTimeoutException -> "O servidor demorou para responder (pode ter gravado: repetir não duplica)."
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
