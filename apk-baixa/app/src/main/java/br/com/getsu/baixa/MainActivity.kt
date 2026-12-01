package br.com.getsu.baixa

import android.content.Intent
import android.graphics.Color
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Bundle
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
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
 * Fluxo: Ler etiqueta (QR "MZ1|E..|D..|O..|S..") -> o servidor valida a assinatura e devolve a situação ATUAL
 * da demanda -> prévia com a quantidade editável (padrão = pendente) -> Confirmar -> requisição no ERP.
 * O token é gerado por leitura: repetir "Confirmar" depois de um erro de rede não baixa duas vezes.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var cfg: Config
    private lateinit var txConfig: TextView
    private lateinit var txMsg: TextView
    private lateinit var painel: LinearLayout
    private lateinit var edQtde: EditText
    private lateinit var btConfirmar: Button
    private lateinit var btLer: Button

    private var qrAtual: String? = null
    private var demanda: JSONObject? = null
    private var token: String = ""
    private var ocupado = false

    private val fmt: NumberFormat = NumberFormat.getNumberInstance(Locale("pt", "BR")).apply { maximumFractionDigits = 3 }

    private val leitor = registerForActivityResult(ScanContract()) { r ->
        val texto = r.contents
        if (texto != null) buscar(texto.trim())
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        cfg = Config(this)
        txConfig = findViewById(R.id.txConfig)
        txMsg = findViewById(R.id.txMsg)
        painel = findViewById(R.id.painel)
        edQtde = findViewById(R.id.edQtde)
        btConfirmar = findViewById(R.id.btConfirmar)
        btLer = findViewById(R.id.btLer)

        btLer.setOnClickListener { abrirLeitor() }
        findViewById<Button>(R.id.btCancelar).setOnClickListener { limpar("Baixa cancelada.", Color.DKGRAY) }
        btConfirmar.setOnClickListener { confirmar() }
    }

    override fun onResume() {
        super.onResume()
        txConfig.text = if (cfg.completa) "Servidor: ${cfg.servidor}\nOperador: ${cfg.operador}"
        else "App não configurado: toque em Configurar."
        if (!cfg.completa) startActivity(Intent(this, ConfigActivity::class.java))
    }

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menu.add(0, 1, 0, R.string.configurar).setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        if (item.itemId == 1) {
            startActivity(Intent(this, ConfigActivity::class.java))
            return true
        }
        return super.onOptionsItemSelected(item)
    }

    private fun abrirLeitor() {
        if (!cfg.completa) {
            startActivity(Intent(this, ConfigActivity::class.java))
            return
        }
        val op = ScanOptions()
            .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            .setPrompt("Aponte para o QR da etiqueta")
            .setBeepEnabled(true)
            .setOrientationLocked(false)
        leitor.launch(op)
    }

    private fun api() = Api(cfg.servidor, cfg.senha)

    private fun mensagem(texto: String, cor: Int) {
        txMsg.setTextColor(cor)
        txMsg.text = texto
    }

    private fun limpar(texto: String, cor: Int) {
        qrAtual = null
        demanda = null
        painel.visibility = View.GONE
        mensagem(texto, cor)
    }

    private fun buscar(qr: String) {
        if (ocupado) return
        ocupado = true
        painel.visibility = View.GONE
        mensagem("Consultando etiqueta…", Color.DKGRAY)
        thread {
            try {
                val d = api().demanda(qr)
                runOnUiThread {
                    ocupado = false
                    mostrar(qr, d)
                }
            } catch (e: Exception) {
                runOnUiThread {
                    ocupado = false
                    bipErro()
                    limpar(erroTexto(e), Color.RED)
                }
            }
        }
    }

    private fun mostrar(qr: String, d: JSONObject) {
        qrAtual = qr
        demanda = d
        token = UUID.randomUUID().toString() // novo por leitura
        val ordem = d.getJSONObject("ordem")
        val um = d.optString("um")
        findViewById<TextView>(R.id.txOrdem).text =
            "OF ${ordem.optString("numOrdem")} (${ordem.optString("tipoOrdem")}) · produto ${ordem.optString("codItem")}"
        findViewById<TextView>(R.id.txCod).text = d.optString("codItem")
        val masc = d.optString("mascara")
        findViewById<TextView>(R.id.txDesc).text = d.optString("descricao") + (if (masc.isNotEmpty()) "\n$masc" else "")
        val pend = d.optDouble("qtdePendente", 0.0)
        findViewById<TextView>(R.id.txQtds).text =
            "Total da OF: ${fmt.format(d.optDouble("qtde"))} $um\n" +
                "Já baixado: ${fmt.format(d.optDouble("qtdeRequisitada"))} $um\n" +
                "Pendente: ${fmt.format(pend)} $um\n" +
                "Estoque: ${fmt.format(d.optDouble("estoque"))} $um\n" +
                "Almoxarifado: ${d.optString("almox")}"
        painel.visibility = View.VISIBLE
        val pode = d.optBoolean("podeConsumir") && d.optBoolean("consumoAtivo")
        edQtde.isEnabled = pode
        btConfirmar.isEnabled = pode
        findViewById<TextView>(R.id.txRotuloQtde).text = "Quantidade a baixar ($um, máx. ${fmt.format(pend)})"
        if (pode) {
            edQtde.setText(numeroTexto(pend))
            edQtde.requestFocus()
            mensagem("Confira e confirme a baixa.", Color.DKGRAY)
        } else {
            edQtde.setText("")
            bipErro()
            val motivo = if (!d.optBoolean("consumoAtivo")) "Baixa desativada no servidor." else d.optString("motivo")
            mensagem("Não é possível baixar: $motivo", Color.RED)
        }
    }

    private fun confirmar() {
        val d = demanda ?: return
        val qr = qrAtual ?: return
        if (ocupado) return
        val qtde = edQtde.text.toString().trim().replace(",", ".").toDoubleOrNull()
        val pend = d.optDouble("qtdePendente", 0.0)
        if (qtde == null || qtde <= 0) {
            mensagem("Informe uma quantidade maior que zero.", Color.RED)
            return
        }
        if (qtde > pend + 1e-9) {
            mensagem("Quantidade maior que o pendente (${fmt.format(pend)}).", Color.RED)
            return
        }
        val um = d.optString("um")
        AlertDialog.Builder(this)
            .setTitle("Confirmar baixa")
            .setMessage("Baixar ${fmt.format(qtde)} $um de ${d.optString("codItem")} na OF ${d.getJSONObject("ordem").optString("numOrdem")}?")
            .setNegativeButton("Voltar", null)
            .setPositiveButton("Baixar") { _, _ -> gravar(d, qr, qtde) }
            .show()
    }

    private fun gravar(d: JSONObject, qr: String, qtde: Double) {
        ocupado = true
        btConfirmar.isEnabled = false
        mensagem("Gravando no ERP…", Color.DKGRAY)
        thread {
            try {
                val r = api().consumir(d.optInt("empresaId", 1), d.getLong("demandaId"), qtde, cfg.operador, qr, token)
                runOnUiThread {
                    ocupado = false
                    val um = d.optString("um")
                    limpar(
                        "Baixado ${fmt.format(qtde)} $um de ${d.optString("codItem")}" +
                            (if (r.optBoolean("repetido")) " (já estava gravado)" else "") +
                            ".\nPendente agora: ${fmt.format(r.optDouble("qtdePendente"))} $um · lançamento ${r.optString("lcto")}",
                        Color.rgb(0, 120, 0),
                    )
                }
            } catch (e: Exception) {
                runOnUiThread {
                    ocupado = false
                    btConfirmar.isEnabled = true // mesmo token: tentar de novo não duplica
                    bipErro()
                    mensagem("Não baixou: " + erroTexto(e), Color.RED)
                }
            }
        }
    }

    private fun erroTexto(e: Exception): String = when (e) {
        is ApiErro -> if (e.status == 401) "Senha recusada. Confira em Configurar." else (e.message ?: "Erro ${e.status}")
        is java.net.SocketTimeoutException -> "O servidor demorou para responder. Confira se a baixa entrou antes de repetir."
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
