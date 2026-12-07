package br.com.getsu.contagem

import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.Filter
import android.widget.Filterable
import android.widget.TextView

/** Adaptador do campo de codigo: consulta a base local (SQLite) a cada letra digitada, sem filtrar de novo por cima. */
class SugestaoAdapter(
    private val ctx: Context,
    private val consulta: (String) -> List<Sugestao>
) : BaseAdapter(), Filterable {

    private var lista: List<Sugestao> = emptyList()

    override fun getCount() = lista.size
    override fun getItem(posicao: Int): Sugestao = lista[posicao]
    override fun getItemId(posicao: Int) = posicao.toLong()

    override fun getView(posicao: Int, reuso: View?, pai: ViewGroup): View {
        val t = (reuso as? TextView) ?: TextView(ctx).apply {
            textSize = 17f
            setTextColor(Cor.texto)
            setPadding(ctx.dp(14), ctx.dp(12), ctx.dp(14), ctx.dp(12))
        }
        val s = lista[posicao]
        t.text = if (s.descricao.isEmpty()) s.cod else "${s.cod}  ·  ${s.descricao}"
        return t
    }

    override fun getFilter(): Filter = object : Filter() {
        override fun performFiltering(texto: CharSequence?): FilterResults {
            val r = FilterResults()
            val l = if (texto.isNullOrBlank()) emptyList() else consulta(texto.toString())
            r.values = l
            r.count = l.size
            return r
        }

        @Suppress("UNCHECKED_CAST")
        override fun publishResults(texto: CharSequence?, r: FilterResults?) {
            lista = (r?.values as? List<Sugestao>) ?: emptyList()
            notifyDataSetChanged()
        }

        // Ao escolher uma sugestao, o campo recebe so o codigo
        override fun convertResultToString(valor: Any?): CharSequence = (valor as? Sugestao)?.cod ?: ""
    }
}
