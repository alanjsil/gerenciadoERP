package br.com.getsu.contagem

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Paleta e helpers das telas (montadas em codigo, como no MAZI Baixa; campos grandes para uso com uma mao: RNF04).
 * Mesmas cores do Gerenciador (gerenciador.css / mobile.css): escuro por padrao, claro opcional.
 * Chame Cor.aplicar(escuro) antes de montar qualquer tela.
 */
object Cor {
    var escuro = true
        private set
    var fundo = 0; var cartao = 0; var primaria = 0; var texto = 0; var suave = 0
    var ok = 0; var okFundo = 0; var erro = 0; var erroFundo = 0
    var aviso = 0; var avisoFundo = 0; var infoFundo = 0; var linha = 0

    init { aplicar(true) }

    fun aplicar(escuro: Boolean) {
        this.escuro = escuro
        fun c(h: String) = Color.parseColor(h)
        fundo = c(if (escuro) "#0F1117" else "#F4F5F8")
        cartao = c(if (escuro) "#1A1D27" else "#FFFFFF")
        linha = c(if (escuro) "#2A2D3A" else "#DDE1E8")
        texto = c(if (escuro) "#E4E4E7" else "#262A33")
        suave = c(if (escuro) "#9CA3AF" else "#666E7D")
        primaria = c(if (escuro) "#3B82F6" else "#2563EB")
        infoFundo = if (escuro) Color.argb(41, 59, 130, 246) else Color.argb(26, 37, 99, 235)
        ok = c(if (escuro) "#22C55E" else "#15803D")
        okFundo = if (escuro) Color.argb(36, 34, 197, 94) else Color.argb(26, 21, 128, 61)
        erro = c(if (escuro) "#F87171" else "#B91C1C")
        erroFundo = if (escuro) Color.argb(36, 239, 68, 68) else Color.argb(23, 220, 38, 38)
        aviso = c(if (escuro) "#FBBF24" else "#92400E")
        avisoFundo = if (escuro) Color.argb(36, 234, 179, 8) else Color.argb(26, 161, 98, 7)
    }
}

fun Context.dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

fun Context.fundoArredondado(cor: Int, borda: Int = Color.TRANSPARENT, raio: Int = 10): GradientDrawable =
    GradientDrawable().apply {
        setColor(cor)
        cornerRadius = dp(raio).toFloat()
        if (borda != Color.TRANSPARENT) setStroke(dp(1), borda)
    }

fun Context.titulo(texto: String): TextView = TextView(this).apply {
    text = texto
    textSize = 22f
    setTypeface(typeface, Typeface.BOLD)
    setTextColor(Cor.texto)
    setPadding(0, dp(4), 0, dp(10))
}

fun Context.rotulo(texto: String): TextView = TextView(this).apply {
    text = texto
    textSize = 13f
    setTextColor(Cor.suave)
    setPadding(dp(2), dp(10), 0, dp(3))
}

fun Context.texto(texto: String, tamanho: Float = 16f, cor: Int = Cor.texto, negrito: Boolean = false): TextView =
    TextView(this).apply {
        text = texto
        textSize = tamanho
        setTextColor(cor)
        if (negrito) setTypeface(typeface, Typeface.BOLD)
    }

/** Faixa colorida de mensagem (sucesso, erro, aviso). */
fun Context.faixa(texto: String, cor: Int, fundo: Int): TextView = TextView(this).apply {
    text = texto
    textSize = 16f
    setTextColor(cor)
    background = fundoArredondado(fundo)
    setPadding(dp(14), dp(12), dp(14), dp(12))
}

fun Context.campo(dica: String, tipo: Int = InputType.TYPE_CLASS_TEXT): EditText = EditText(this).apply {
    hint = dica
    inputType = tipo
    textSize = 20f
    setTextColor(Cor.texto)
    setSingleLine(true)
    background = fundoArredondado(Cor.cartao, Cor.linha)
    setPadding(dp(14), 0, dp(14), 0)
    minimumHeight = dp(56)
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56))
}

fun Context.botao(texto: String, principal: Boolean = true, aoClicar: () -> Unit): Button = Button(this).apply {
    text = texto
    textSize = 17f
    isAllCaps = false
    setTextColor(if (principal) Color.WHITE else Cor.primaria)
    background = fundoArredondado(if (principal) Cor.primaria else Cor.cartao, Cor.primaria)
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(58)).apply { topMargin = dp(10) }
    setOnClickListener { aoClicar() }
}

fun Context.cartao(): LinearLayout = LinearLayout(this).apply {
    orientation = LinearLayout.VERTICAL
    background = fundoArredondado(Cor.cartao, Cor.linha)
    setPadding(dp(14), dp(12), dp(14), dp(12))
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        .apply { topMargin = dp(8) }
}

fun Context.espaco(altura: Int): View = View(this).apply {
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(altura))
}

fun Context.linhaHorizontal(): LinearLayout = LinearLayout(this).apply {
    orientation = LinearLayout.HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
}
