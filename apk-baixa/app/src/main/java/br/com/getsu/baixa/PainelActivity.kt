package br.com.getsu.baixa

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.Gravity
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity

/**
 * Tela inicial: a versão de celular do Gerenciador (/m: OF, Estoque, Compras, Estrutura) num WebView.
 * Substitui o antigo PWA, que não instalava sem https. Os dados vêm sempre ao vivo do servidor.
 * Sem conexão, um painel nativo (não uma página) mostra o erro com "Tentar de novo".
 */
class PainelActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private lateinit var erroPainel: LinearLayout
    private lateinit var erroTexto: TextView
    private lateinit var cfg: Config
    private var urlCarregada = ""
    private var falhou = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        cfg = Config(this)
        val dp = resources.displayMetrics.density
        web = WebView(this)
        erroTexto = TextView(this).apply {
            textSize = 16f
            setTextColor(Color.rgb(18, 32, 43))
            gravity = Gravity.CENTER
        }
        val btTentar = Button(this).apply {
            text = "Tentar de novo"
            setOnClickListener { recarregar() }
        }
        erroPainel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.WHITE)
            setPadding((24 * dp).toInt(), 0, (24 * dp).toInt(), 0)
            visibility = View.GONE
            addView(erroTexto)
            addView(btTentar, LinearLayout.LayoutParams(-2, -2).apply { topMargin = (16 * dp).toInt() })
        }
        setContentView(FrameLayout(this).apply {
            addView(web, FrameLayout.LayoutParams(-1, -1))
            addView(erroPainel, FrameLayout.LayoutParams(-1, -1))
        })

        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true // empresa e tema da versão de celular ficam no localStorage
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
                startActivity(Intent(Intent.ACTION_VIEW, alvo)) // link de fora: navegador
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                falhou = false
            }

            override fun onPageFinished(view: WebView, url: String?) {
                erroPainel.visibility = if (falhou) View.VISIBLE else View.GONE
            }

            override fun onReceivedError(view: WebView, req: WebResourceRequest, erro: WebResourceError) {
                if (!req.isForMainFrame) return
                falhou = true
                erroTexto.text = "Sem conexão com o Gerenciador\n${cfg.servidor}\n\n" +
                    "Confira se o servidor está ligado e se o celular está no Wi-Fi da empresa.\n\n(${erro.description})"
                erroPainel.visibility = View.VISIBLE
            }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // o "voltar" fecha o detalhe aberto na página (ela empilha o history) antes de sair do app
                if (!falhou && web.canGoBack()) web.goBack() else finish()
            }
        })
    }

    private fun recarregar() {
        if (!cfg.completa) return
        urlCarregada = cfg.servidor + "/m"
        erroPainel.visibility = View.GONE
        web.loadUrl(urlCarregada)
    }

    override fun onResume() {
        super.onResume()
        if (!cfg.completa) {
            startActivity(Intent(this, ConfigActivity::class.java))
            return
        }
        if (cfg.servidor + "/m" != urlCarregada) recarregar() // primeira vez ou servidor trocado em Configurar
    }

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menu.add(0, 1, 0, "Baixa").setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
        menu.add(0, 2, 1, "Atualizar").setShowAsAction(MenuItem.SHOW_AS_ACTION_NEVER)
        menu.add(0, 3, 2, R.string.configurar).setShowAsAction(MenuItem.SHOW_AS_ACTION_NEVER)
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        when (item.itemId) {
            1 -> startActivity(Intent(this, BaixaActivity::class.java))
            2 -> recarregar()
            3 -> startActivity(Intent(this, ConfigActivity::class.java))
            else -> return super.onOptionsItemSelected(item)
        }
        return true
    }
}
