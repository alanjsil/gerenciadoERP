package br.com.getsu.contagem

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** Dados da sessao (RF01/RF02): ficam fixos ate o contador trocar. O contador e' sempre normalizado em maiusculas. */
class Sessao(
    val contador: String, val empresa: Int, val deposito: String, val corredor: String, val nr: Int,
    val fechado: Boolean = false
) {
    /** Corredor aberto = lido do QR da prateleira e ainda nao fechado. So com corredor aberto se pode lancar. */
    val corredorAberto: Boolean get() = corredor.isNotEmpty() && !fechado
    val resumo: String get() = "${nr}ª contagem · Emp $empresa · Dep $deposito · " +
        (if (corredor.isEmpty()) "sem corredor" else if (fechado) "Corr $corredor (fechado)" else "Corr $corredor") + " · $contador"
}

class Store(ctx: Context) {
    private val p = ctx.getSharedPreferences("contagem", Context.MODE_PRIVATE)

    var servidor: String
        get() = p.getString("servidor", "") ?: ""
        set(v) = p.edit().putString("servidor", v.trim()).apply()

    var chave: String
        get() = p.getString("chave", "") ?: ""
        set(v) = p.edit().putString("chave", v.trim()).apply()

    var empresaPadrao: Int
        get() = p.getInt("empresa", 1)
        set(v) = p.edit().putInt("empresa", v).apply()

    var ultimoNome: String
        get() = p.getString("nome", "") ?: ""
        set(v) = p.edit().putString("nome", v).apply()

    var sessao: Sessao?
        get() {
            val nome = p.getString("s_contador", null) ?: return null
            return Sessao(
                nome, p.getInt("s_empresa", 1), p.getString("s_deposito", "") ?: "",
                p.getString("s_corredor", "") ?: "", p.getInt("s_nr", 1), p.getBoolean("s_fechado", false)
            )
        }
        set(s) {
            val e = p.edit()
            if (s == null) {
                e.remove("s_contador")
            } else {
                e.putString("s_contador", s.contador).putInt("s_empresa", s.empresa)
                    .putString("s_deposito", s.deposito).putString("s_corredor", s.corredor).putInt("s_nr", s.nr)
                    .putBoolean("s_fechado", s.fechado)
            }
            e.apply()
        }

    /** Depositos por empresa, baixados da API e guardados para uso offline. */
    fun depositos(empresa: Int): List<Pair<String, String>> {
        val txt = p.getString("depositos_$empresa", null) ?: return emptyList()
        val arr = JSONArray(txt)
        return (0 until arr.length()).map { val o = arr.getJSONObject(it); o.getString("codigo") to o.optString("descricao") }
    }

    fun salvarDepositos(empresa: Int, lista: List<Pair<String, String>>) {
        val arr = JSONArray()
        for ((c, d) in lista) arr.put(JSONObject().put("codigo", c).put("descricao", d))
        p.edit().putString("depositos_$empresa", arr.toString()).apply()
    }

    /** Nome de cada empresa, baixado da API e guardado para uso offline (sem nome, o app mostra "Empresa N"). */
    fun nomeEmpresa(id: Int): String = p.getString("empresa_nome_$id", null)?.takeIf { it.isNotBlank() } ?: "Empresa $id"

    fun salvarEmpresas(lista: List<Pair<Int, String>>) {
        val e = p.edit()
        for ((id, nome) in lista) e.putString("empresa_nome_$id", nome.trim())
        e.apply()
    }

    /** Teclado do campo de codigo: true = numerico (padrao: 99% dos codigos sao so numeros). */
    var tecladoNumerico: Boolean
        get() = p.getBoolean("teclado_num", true)
        set(v) = p.edit().putBoolean("teclado_num", v).apply()

    /** "dark" (padrao) ou "light": os mesmos valores de mazi_tema do Gerenciador. */
    var tema: String
        get() = p.getString("tema", "dark") ?: "dark"
        set(v) = p.edit().putString("tema", v).apply()

    var ultimaSync: String
        get() = p.getString("ultima_sync", "") ?: ""
        set(v) = p.edit().putString("ultima_sync", v).apply()

    var ultimaBase: String
        get() = p.getString("ultima_base", "") ?: ""
        set(v) = p.edit().putString("ultima_base", v).apply()
}
