package br.com.getsu.baixa

import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Bundle
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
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
 * O token é gerado a cada diálogo aberto: tocar "Baixar" de novo depois de um erro de rede não duplica.
 */
class BaixaActivity : AppCompatActivity() {

    private data class Comp(
        val demandaId: Long, val cod: String, val desc: String, val masc: String, val almox: String,
        val qtde: Double, val requis: Double, val pend: Double, val final: Boolean, val estoque: Double, val um: String,
    )

    private lateinit var cfg: Config
    private lateinit var spEmpresa: Spinner
    private lateinit var edOrdem: EditText
    private lateinit var txMsg: TextView
    private lateinit var txCab: TextView
    private lateinit var lista: LinearLayout

    private var empresaIds = listOf<Int>()
    private var ordemAtual: String? = null     // nº da OF mostrada
    private var empresaOrdem = 1                // empresa da OF mostrada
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
        setContentView(R.layout.activity_baixa)
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        title = "Baixa de componentes"
        cfg = Config(this)
        spEmpresa = findViewById(R.id.spEmpresa)
        edOrdem = findViewById(R.id.edOrdem)
        txMsg = findViewById(R.id.txMsg)
        txCab = findViewById(R.id.txCab)
        lista = findViewById(R.id.lista)

        findViewById<Button>(R.id.btBuscar).setOnClickListener { buscarDigitada() }
        findViewById<Button>(R.id.btLer).setOnClickListener { abrirLeitor() }
        edOrdem.setOnEditorActionListener { _, acao, _ ->
            if (acao == EditorInfo.IME_ACTION_SEARCH) { buscarDigitada(); true } else false
        }
        carregarEmpresas()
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

    private fun mensagem(texto: String, cor: Int) {
        txMsg.setTextColor(cor)
        txMsg.text = texto
    }

    // ---- empresa ----------------------------------------------------------------------------------
    private fun carregarEmpresas() {
        thread {
            val nomes = mutableListOf<String>()
            val ids = mutableListOf<Int>()
            try {
                val arr = api().empresas()
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    ids.add(o.getInt("id"))
                    nomes.add("Empresa ${o.getInt("id")} · ${o.optString("nome")}")
                }
            } catch (e: Exception) {
                ids.add(cfg.empresaId)
                nomes.add("Empresa ${cfg.empresaId}")
            }
            runOnUiThread {
                empresaIds = ids
                spEmpresa.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_dropdown_item, nomes)
                spEmpresa.setSelection(ids.indexOf(cfg.empresaId).coerceAtLeast(0))
                spEmpresa.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
                    override fun onItemSelected(p: AdapterView<*>?, v: View?, pos: Int, id: Long) {
                        cfg.empresaId = empresaIds[pos]
                    }
                    override fun onNothingSelected(p: AdapterView<*>?) {}
                }
            }
        }
    }

    // ---- carga da OF ------------------------------------------------------------------------------
    private fun buscarDigitada() {
        val num = edOrdem.text.toString().filter { it.isDigit() }
        if (num.isEmpty()) {
            mensagem("Digite o número da OF.", Color.RED)
            return
        }
        (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(edOrdem.windowToken, 0)
        carregarOrdem(num, cfg.empresaId, null)
    }

    /** depois: chamado com a lista já desenhada (ex.: abrir o componente do QR). */
    private fun carregarOrdem(num: String, empresa: Int, depois: (() -> Unit)?) {
        if (ocupado) return
        ocupado = true
        mensagem("Carregando OF $num…", Color.DKGRAY)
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
                    mensagem(erroTexto(e), Color.RED)
                }
            }
        }
    }

    private fun mostrarOrdem(num: String, empresa: Int, j: JSONObject) {
        val manterScroll = num == ordemAtual
        val scroll = findViewById<ScrollView>(R.id.scroll).scrollY
        ordemAtual = num
        empresaOrdem = empresa
        edOrdem.setText(num)
        consumoAtivo = j.optBoolean("consumoAtivo", true)
        val cab = j.getJSONObject("cabecalho")
        ordemEncerrada = cab.optInt("final") == 1
        val masc = cab.optString("mascara").takeIf { it.isNotEmpty() && it != "null" }
        txCab.text = "OF ${cab.optString("numOrdem")} (${cab.optString("tipoOrdem")})" +
            (if (ordemEncerrada) " · ENCERRADA" else "") +
            "\n${cab.optString("codItem")} · ${cab.optString("descricao")}" + (masc?.let { "\n$it" } ?: "") +
            "\nQtde ${fmt.format(cab.optDouble("qtde", 0.0))} · pendente ${fmt.format(cab.optDouble("qtdePendente", 0.0))}"
        txCab.visibility = View.VISIBLE

        val cols = j.getJSONArray("columns")
        val ix = HashMap<String, Int>()
        for (i in 0 until cols.length()) ix[cols.getString(i)] = i
        val rows = j.getJSONArray("rows")
        val novos = mutableListOf<Comp>()
        for (i in 0 until rows.length()) {
            val r = rows.getJSONArray(i)
            fun s(c: String) = r.opt(ix[c] ?: -1)?.takeIf { it != JSONObject.NULL }?.toString() ?: ""
            fun d(c: String) = s(c).toDoubleOrNull() ?: 0.0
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
            !consumoAtivo -> mensagem("Baixa desativada no servidor (só consulta).", Color.RED)
            ordemEncerrada -> mensagem("OF encerrada: não aceita baixa.", Color.RED)
            comps.isEmpty() -> mensagem("A OF não tem componentes.", Color.DKGRAY)
            faltam == 0 -> mensagem("Todos os componentes já foram baixados.", Color.rgb(0, 120, 0))
            else -> mensagem("$faltam de ${comps.size} componentes a baixar. Toque em um para baixar.", Color.DKGRAY)
        }
        if (manterScroll) findViewById<ScrollView>(R.id.scroll).post { findViewById<ScrollView>(R.id.scroll).scrollTo(0, scroll) }
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun desenharLista() {
        lista.removeAllViews()
        for (c in comps) {
            val aberto = c.pend > 0 && !c.final
            val falta = aberto && c.estoque < c.pend
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(12), dp(10), dp(12), dp(10))
                background = GradientDrawable().apply {
                    cornerRadius = dp(4).toFloat()
                    setColor(if (aberto) Color.WHITE else Color.rgb(236, 239, 242))
                    setStroke(dp(if (aberto) 2 else 1), if (falta) Color.rgb(200, 60, 45) else Color.rgb(203, 211, 218))
                }
                layoutParams = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) }
            }
            val topo = TextView(this).apply {
                text = c.cod + if (aberto) "" else "   ✓ baixado"
                textSize = 18f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(if (aberto) Color.rgb(18, 32, 43) else Color.rgb(31, 122, 58))
            }
            val desc = TextView(this).apply {
                text = c.desc + if (c.masc.isNotEmpty()) "\n${c.masc}" else ""
                textSize = 13f
                setTextColor(Color.rgb(91, 107, 120))
            }
            val qtds = TextView(this).apply {
                text = "Pendente ${fmt.format(c.pend)} de ${fmt.format(c.qtde)} ${c.um} · estoque ${fmt.format(c.estoque)}" +
                    if (falta) "  (estoque insuficiente)" else ""
                textSize = 14f
                setTextColor(if (falta) Color.rgb(164, 40, 28) else Color.rgb(18, 32, 43))
                setPadding(0, dp(4), 0, 0)
            }
            card.addView(topo)
            card.addView(desc)
            card.addView(qtds)
            card.setOnClickListener { abrirBaixa(c, null) }
            lista.addView(card)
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
        mensagem("Consultando etiqueta…", Color.DKGRAY)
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
                        if (c != null) abrirBaixa(c, qr) else mensagem("Componente da etiqueta não está mais na OF $num.", Color.RED)
                    }
                }
            } catch (e: Exception) {
                runOnUiThread {
                    ocupado = false
                    bipErro()
                    mensagem(erroTexto(e), Color.RED)
                }
            }
        }
    }

    // ---- prévia + baixa -------------------------------------------------------------------------------
    private fun abrirBaixa(c: Comp, qr: String?) {
        if (!consumoAtivo || ordemEncerrada || c.final || c.pend <= 0) {
            val motivo = when {
                !consumoAtivo -> "a baixa está desativada no servidor."
                ordemEncerrada -> "a OF está encerrada."
                else -> "o componente já foi baixado por inteiro."
            }
            bipErro()
            AlertDialog.Builder(this).setTitle(c.cod).setMessage("Não é possível baixar: $motivo").setPositiveButton("OK", null).show()
            return
        }
        val token = UUID.randomUUID().toString()
        val caixa = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(22), dp(8), dp(22), 0)
        }
        val info = TextView(this).apply {
            text = "${c.desc}" + (if (c.masc.isNotEmpty()) "\n${c.masc}" else "") +
                "\n\nTotal na OF: ${fmt.format(c.qtde)} ${c.um}" +
                "\nJá baixado: ${fmt.format(c.requis)} ${c.um}" +
                "\nPendente: ${fmt.format(c.pend)} ${c.um}" +
                "\nEstoque: ${fmt.format(c.estoque)} ${c.um}" +
                "\nAlmoxarifado: ${c.almox}" +
                (if (qr != null) "\n\n(lido pela etiqueta)" else "")
            textSize = 15f
            setTextColor(Color.rgb(18, 32, 43))
        }
        val rotulo = TextView(this).apply {
            text = "Quantidade a baixar (máx. ${fmt.format(c.pend)})"
            setPadding(0, dp(14), 0, 0)
        }
        val ed = EditText(this).apply {
            inputType = android.text.InputType.TYPE_CLASS_NUMBER or android.text.InputType.TYPE_NUMBER_FLAG_DECIMAL
            setText(numeroTexto(c.pend))
            textSize = 26f
            setTypeface(typeface, Typeface.BOLD)
            setSelectAllOnFocus(true)
        }
        val erro = TextView(this).apply {
            setTextColor(Color.RED)
            textSize = 14f
        }
        caixa.addView(info)
        caixa.addView(rotulo)
        caixa.addView(ed)
        caixa.addView(erro)

        val dlg = AlertDialog.Builder(this)
            .setTitle("OF $ordemAtual · ${c.cod}")
            .setView(caixa)
            .setNegativeButton("Cancelar", null)
            .setPositiveButton("Baixar", null) // tratado abaixo para não fechar em caso de erro
            .create()
        dlg.setOnShowListener {
            val btBaixar = dlg.getButton(AlertDialog.BUTTON_POSITIVE)
            btBaixar.setOnClickListener {
                val qtde = ed.text.toString().trim().replace(",", ".").toDoubleOrNull()
                when {
                    qtde == null || qtde <= 0 -> erro.text = "Informe uma quantidade maior que zero."
                    qtde > c.pend + 1e-9 -> erro.text = "Maior que o pendente (${fmt.format(c.pend)})."
                    else -> {
                        erro.setTextColor(Color.DKGRAY)
                        erro.text = "Gravando no ERP…"
                        btBaixar.isEnabled = false
                        dlg.setCancelable(false)
                        gravar(c, qtde, qr, token, onOk = { dlg.dismiss() }, onErro = { msg ->
                            erro.setTextColor(Color.RED)
                            erro.text = msg
                            btBaixar.isEnabled = true // mesmo token: tentar de novo não duplica
                            dlg.setCancelable(true)
                        })
                    }
                }
            }
            ed.requestFocus()
            dlg.window?.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
        }
        dlg.show()
    }

    private fun gravar(c: Comp, qtde: Double, qr: String?, token: String, onOk: () -> Unit, onErro: (String) -> Unit) {
        val num = ordemAtual ?: return
        val emp = empresaOrdem
        thread {
            try {
                val r = api().consumir(emp, c.demandaId, qtde, cfg.operador, qr, token)
                runOnUiThread {
                    onOk()
                    val txt = "Baixado ${fmt.format(qtde)} ${c.um} de ${c.cod}" +
                        (if (r.optBoolean("repetido")) " (já estava gravado)" else "") +
                        " · lançamento ${r.optString("lcto")}"
                    Toast.makeText(this, txt, Toast.LENGTH_SHORT).show()
                    carregarOrdem(num, emp) { mensagem(txt, Color.rgb(0, 120, 0)) }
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
