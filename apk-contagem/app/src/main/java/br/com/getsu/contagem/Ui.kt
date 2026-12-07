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

/** Paleta e helpers das telas (montadas em codigo, como no MAZI Baixa; campos grandes para uso com uma mao: RNF04). */
object Cor {
    val fundo = Color.parseColor("#F4F5F7")
    val cartao = Color.WHITE
    val primaria = Color.parseColor("#1F4E79")
    val texto = Color.parseColor("#1B1F23")
    val suave = Color.parseColor("#5F6B76")
    val ok = Color.parseColor("#2E7D32")
    val okFundo = Color.parseColor("#E6F4EA")
    val erro = Color.parseColor("#C62828")
    val erroFundo = Color.parseColor("#FDECEA")
    val aviso = Color.parseColor("#8A5A00")
    val avisoFundo = Color.parseColor("#FFF4D6")
    val linha = Color.parseColor("#D9DEE3")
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
