package br.com.getsu.baixa

import android.app.Activity
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.text.SpannableString
import android.text.style.ForegroundColorSpan
import android.view.Gravity
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

/** As mesmas cores do public/css/mobile.css (tema escuro = :root, claro = [data-theme="light"]). */
class Paleta(val escuro: Boolean) {
    val bg = if (escuro) cor("#0f1117") else cor("#f4f5f8")
    val card = if (escuro) cor("#1a1d27") else cor("#ffffff")
    val cardPress = if (escuro) cor("#222636") else cor("#eef0f4")
    val surface = if (escuro) cor("#1e2130") else cor("#eceef2")
    val border = if (escuro) cor("#2a2d3a") else cor("#dde1e8")
    val text = if (escuro) cor("#e4e4e7") else cor("#262a33")
    val text2 = if (escuro) cor("#9ca3af") else cor("#666e7d")
    val heading = if (escuro) cor("#ffffff") else cor("#14161c")
    val accent = if (escuro) cor("#3b82f6") else cor("#2563eb")
    val accentSoft = if (escuro) Color.argb(41, 59, 130, 246) else Color.argb(26, 37, 99, 235)
    val red = if (escuro) cor("#ef4444") else cor("#dc2626")
    val redSoft = if (escuro) Color.argb(36, 239, 68, 68) else Color.argb(23, 220, 38, 38)
    val redText = if (escuro) cor("#f87171") else cor("#b91c1c")
    val green = if (escuro) cor("#22c55e") else cor("#15803d")
    val greenSoft = if (escuro) Color.argb(36, 34, 197, 94) else Color.argb(26, 21, 128, 61)
    val yellowText = if (escuro) cor("#fbbf24") else cor("#92400e")

    companion object {
        fun cor(hex: String) = Color.parseColor(hex)
        fun de(ctx: Context) = Paleta(Config(ctx).tema != "light")
    }
}

/** Pequenos construtores de View no estilo da versão de celular (cartões arredondados, botões, campos). */
class Ui(private val ctx: Context, val p: Paleta) {
    private val d = ctx.resources.displayMetrics.density
    fun dp(v: Int) = (v * d).toInt()

    fun fundo(cor: Int, raio: Int = 14, borda: Int? = null, larguraBorda: Int = 1) = GradientDrawable().apply {
        setColor(cor)
        cornerRadius = dp(raio).toFloat()
        if (borda != null) setStroke(dp(larguraBorda), borda)
    }

    fun texto(t: CharSequence = "", tam: Float = 15f, cor: Int = p.text, negrito: Boolean = false) = TextView(ctx).apply {
        text = t
        textSize = tam
        setTextColor(cor)
        if (negrito) setTypeface(typeface, Typeface.BOLD)
    }

    /** primario = azul cheio; senão, cartão com borda. */
    fun botao(t: String, primario: Boolean = false, cor: Int? = null) = Button(ctx).apply {
        text = t
        isAllCaps = false
        textSize = 15f
        setTypeface(typeface, Typeface.BOLD)
        stateListAnimator = null
        minHeight = dp(48)
        setPadding(dp(16), 0, dp(16), 0)
        val fundoCor = cor ?: if (primario) p.accent else p.card
        background = fundo(fundoCor, 12, if (primario || cor != null) null else p.border)
        setTextColor(if (primario || cor != null) Color.WHITE else p.text)
    }

    fun campo(dica: String, tam: Float = 16f) = EditText(ctx).apply {
        hint = dica
        textSize = tam // 16 ou mais: o Android não dá zoom ao focar
        setTextColor(p.text)
        setHintTextColor(p.text2)
        background = fundo(p.card, 12, p.border)
        setPadding(dp(14), dp(12), dp(14), dp(12))
        if (android.os.Build.VERSION.SDK_INT >= 26) importantForAutofill = android.view.View.IMPORTANT_FOR_AUTOFILL_NO
    }

    fun coluna(pad: Int = 0) = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(pad), dp(pad), dp(pad), dp(pad))
    }

    fun linha() = LinearLayout(ctx).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
    }

    /** Grupo de botões "um ou outro" (igual ao .m-seg da página). Devolve o container. */
    fun segmentado(opcoes: List<Pair<String, String>>, atual: String, aoEscolher: (String) -> Unit): LinearLayout {
        val box = linha().apply {
            background = fundo(p.surface, 12, p.border)
            setPadding(dp(3), dp(3), dp(3), dp(3))
        }
        val botoes = mutableListOf<Pair<String, TextView>>()
        fun pintar(sel: String) = botoes.forEach { (v, b) ->
            val ativo = v == sel
            b.background = if (ativo) fundo(p.accent, 10) else null
            b.setTextColor(if (ativo) Color.WHITE else p.text2)
        }
        for ((valor, rotulo) in opcoes) {
            val b = texto(rotulo, 14f, p.text2, negrito = true).apply {
                gravity = Gravity.CENTER
                setPadding(dp(6), dp(9), dp(6), dp(9))
                setOnClickListener { pintar(valor); aoEscolher(valor) }
            }
            botoes.add(valor to b)
            box.addView(b, LinearLayout.LayoutParams(0, -2, 1f))
        }
        pintar(atual)
        return box
    }

    fun lp(w: Int = -1, h: Int = -2, topo: Int = 0, baixo: Int = 0) =
        LinearLayout.LayoutParams(w, h).apply { topMargin = dp(topo); bottomMargin = dp(baixo) }
}

/** Barra do app e barra de status com as cores do tema (título sempre legível). */
fun AppCompatActivity.pintarBarras(p: Paleta, titulo: CharSequence? = null) {
    val barra = if (p.escuro) p.card else p.accent
    supportActionBar?.setBackgroundDrawable(ColorDrawable(barra))
    supportActionBar?.elevation = 0f
    val t = titulo ?: supportActionBar?.title ?: ""
    supportActionBar?.title = SpannableString(t).apply {
        setSpan(ForegroundColorSpan(Color.WHITE), 0, length, 0)
    }
    window.statusBarColor = barra
    window.navigationBarColor = p.bg
    window.decorView.setBackgroundColor(p.bg)
    // ícones da barra de navegação escuros no tema claro (senão somem no fundo claro)
    androidx.core.view.WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = !p.escuro
}

fun Activity.esconderTeclado(v: android.view.View) {
    (getSystemService(Context.INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager)
        .hideSoftInputFromWindow(v.windowToken, 0)
}
