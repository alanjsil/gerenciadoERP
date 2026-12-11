package br.com.getsu.baixa

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.Gravity
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity

/**
 * Tela inicial: a versão de celular do Gerenciador (/m: OF, Compras, Estoque, Estrutura) num WebView.
 * Substitui o antigo PWA, que não instalava sem https. Os dados vêm sempre ao vivo do servidor.
 * A página fala com o app pela ponte window.MaziApp (empresa, tema, título da aba, botão Baixa do rodapé);
 * o app chama window.MaziMobile.atualizar() pelo item "Atualizar" do menu.
 */
class PainelActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private lateinit var erroPainel: LinearLayout
    private lateinit var splash: LinearLayout // logo enquanto a página ainda não chegou (antes era tela preta)
    private lateinit var erroTexto: TextView
    private lateinit var cfg: Config
    private var chaveCarregada = "" // servidor|empresa|tema da página na tela
    private var falhou = false
    private var tituloAba = "MAZI"

    /** Ponte exposta à página (métodos chamados numa thread do WebView, não na de UI). */
    inner class Ponte {
        @JavascriptInterface fun empresaId(): Int = cfg.empresaId
        @JavascriptInterface fun tema(): String = cfg.tema
        @JavascriptInterface fun titulo(t: String) = runOnUiThread {
            tituloAba = t
            pintarBarras(Paleta.de(this@PainelActivity), t)
        }
        @JavascriptInterface fun abrirBaixa() = runOnUiThread {
            startActivity(Intent(this@PainelActivity, BaixaActivity::class.java))
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        cfg = Config(this)
        val ui = Ui(this, Paleta.de(this))
        web = WebView(this)
        erroTexto = ui.texto("", 16f).apply { gravity = Gravity.CENTER }
        val btTentar = ui.botao("Tentar de novo", primario = true).apply { setOnClickListener { recarregar() } }
        erroPainel = ui.coluna(24).apply {
            gravity = Gravity.CENTER
            visibility = View.GONE
            addView(erroTexto)
            addView(btTentar, ui.lp(LinearLayout.LayoutParams.WRAP_CONTENT, topo = 16))
        }
        splash = ui.coluna(24).apply {
            gravity = Gravity.CENTER
            setBackgroundColor(ui.p.bg)
            addView(android.widget.ImageView(this@PainelActivity).apply { setImageResource(R.mipmap.ic_launcher) },
                LinearLayout.LayoutParams(ui.dp(112), ui.dp(112)))
            addView(ui.texto("Carregando…", 15f, ui.p.text2).apply { gravity = Gravity.CENTER }, ui.lp(topo = 16))
        }
        setContentView(FrameLayout(this).apply {
            addView(web, FrameLayout.LayoutParams(-1, -1))
            addView(splash, FrameLayout.LayoutParams(-1, -1))
            addView(erroPainel, FrameLayout.LayoutParams(-1, -1))
        })

        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true // a página guarda aba/depósito escolhidos no localStorage
        // Só a página do próprio servidor configurado navega aqui dentro (links de fora vão ao navegador).
        web.addJavascriptInterface(Ponte(), "MaziApp")
        web.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                Log.i("MaziPainel", "${m.messageLevel()} ${m.sourceId()}:${m.lineNumber()} ${m.message()}")
                return true
            }
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val alvo = req.url
                val base = Uri.parse(cfg.servidor)
                if (alvo.host == base.host && alvo.port == base.port) return false
                startActivity(Intent(Intent.ACTION_VIEW, alvo))
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                falhou = false
            }

            override fun onPageFinished(view: WebView, url: String?) {
                erroPainel.visibility = if (falhou) View.VISIBLE else View.GONE
                splash.visibility = View.GONE
            }

            override fun onReceivedError(view: WebView, req: WebResourceRequest, erro: WebResourceError) {
                if (!req.isForMainFrame) return
                falhou = true
                erroTexto.text = "Sem conexão com o Gerenciador\n${cfg.servidor}\n\n" +
                    "Confira se o servidor está ligado e se o celular está no Wi-Fi da empresa.\n\n(${erro.description})"
                erroPainel.visibility = View.VISIBLE
                splash.visibility = View.GONE
            }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // o "voltar" fecha o detalhe aberto na página (ela empilha o history) antes de sair do app
                if (!falhou && web.canGoBack()) web.goBack() else if (!Kiosk.travado(this@PainelActivity)) finish()
            }
        })
    }

    private fun chave() = "${cfg.servidor}|${cfg.empresaId}|${cfg.tema}"

    private fun recarregar() {
        if (!cfg.completa) return
        chaveCarregada = chave()
        erroPainel.visibility = View.GONE
        splash.visibility = View.VISIBLE
        web.loadUrl(cfg.servidor + "/m")
    }

    override fun onResume() {
        super.onResume()
        Kiosk.aplicar(this) // só age se o app for Device Owner (antes do desvio para Configurar)
        val p = Paleta.de(this)
        pintarBarras(p, tituloAba)
        web.setBackgroundColor(p.bg)
        erroPainel.setBackgroundColor(p.bg)
        erroTexto.setTextColor(p.text)
        if (!cfg.completa) {
            startActivity(Intent(this, ConfigActivity::class.java))
            return
        }
        if (chave() != chaveCarregada) recarregar() // primeira vez, ou servidor/empresa/tema trocados em Configurar
    }

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menu.add(0, 1, 0, "Atualizar").setShowAsAction(MenuItem.SHOW_AS_ACTION_NEVER)
        menu.add(0, 2, 1, R.string.configurar).setShowAsAction(MenuItem.SHOW_AS_ACTION_NEVER)
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        when (item.itemId) {
            1 -> if (falhou) recarregar()
                 else web.evaluateJavascript("window.MaziMobile ? (MaziMobile.atualizar(), 1) : 0") { r ->
                     if (r != "1") recarregar() // página antiga/sem a função: recarrega inteira
                 }
            2 -> startActivity(Intent(this, ConfigActivity::class.java))
            else -> return super.onOptionsItemSelected(item)
        }
        return true
    }
}
