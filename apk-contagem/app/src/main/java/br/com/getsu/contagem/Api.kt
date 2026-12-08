package br.com.getsu.contagem

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class ErroApi(mensagem: String, val codigo: Int = 0) : Exception(mensagem)

/** Resultado de um lancamento no servidor: ok | duplicado | cancelado | rejeitado | erro. */
class ResultadoSync(val idLocal: String, val status: String, val motivo: String?)

/** Cliente HTTP do Gerenciador MAZI (rotas /api/inventario/...). Chamar sempre fora da thread da interface. */
class Api(servidor: String, private val chave: String) {
    private val base: String = servidor.trim().let {
        val comEsquema = if (it.startsWith("http://") || it.startsWith("https://")) it else "http://$it"
        // O servidor fala so http na rede interna: se alguem colar https://, troca (mesma regra do MAZI Baixa).
        comEsquema.replaceFirst("https://", "http://").trimEnd('/')
    }

    private fun chamar(metodo: String, caminho: String, corpo: String? = null, leituraMs: Int = 60000): String {
        if (base == "http://") throw ErroApi("Informe o endereço do servidor.")
        val con = URL(base + caminho).openConnection() as HttpURLConnection
        try {
            con.requestMethod = metodo
            con.connectTimeout = 10000
            con.readTimeout = leituraMs
            con.setRequestProperty("Accept", "application/json")
            if (chave.isNotEmpty()) con.setRequestProperty("X-Inventario-Chave", chave)
            if (corpo != null) {
                con.doOutput = true
                con.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                con.outputStream.use { it.write(corpo.toByteArray(Charsets.UTF_8)) }
            }
            val codigo = con.responseCode
            val fluxo = if (codigo in 200..299) con.inputStream else con.errorStream
            val texto = fluxo?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (codigo !in 200..299) {
                val detalhe = try { JSONObject(texto).optString("detail", "") } catch (e: Exception) { "" }
                throw ErroApi(if (detalhe.isNotEmpty()) detalhe else "Servidor respondeu $codigo.", codigo)
            }
            return texto
        } catch (e: ErroApi) {
            throw e
        } catch (e: Exception) {
            throw ErroApi("Sem conexão com o servidor (${e.javaClass.simpleName}).")
        } finally {
            con.disconnect()
        }
    }

    fun saude() { chamar("GET", "/api/health", leituraMs = 8000) }

    /** Nomes das empresas (id -> nome), do mesmo /api/empresas do Gerenciador. */
    fun empresas(): List<Pair<Int, String>> {
        val arr = JSONArray(chamar("GET", "/api/empresas", leituraMs = 15000))
        return (0 until arr.length()).map { val o = arr.getJSONObject(it); o.getInt("id") to o.optString("nome") }
    }

    fun depositos(empresa: Int): List<Pair<String, String>> {
        val arr = JSONArray(chamar("GET", "/api/inventario/depositos?empresa_id=$empresa"))
        return (0 until arr.length()).map { val o = arr.getJSONObject(it); o.getString("codigo") to o.optString("descricao") }
    }

    fun itens(empresa: Int): List<Item> {
        val arr = JSONObject(chamar("GET", "/api/inventario/itens?empresa_id=$empresa", leituraMs = 120000))
            .getJSONArray("itens")
        return (0 until arr.length()).map {
            val o = arr.getJSONObject(it)
            Item(empresa, o.getString("codItem"), o.optString("mascara", SEM_MASCARA).ifEmpty { SEM_MASCARA }, o.optString("descricao"), o.optString("unidade"))
        }
    }

    fun enviar(lote: List<Lanc>): List<ResultadoSync> {
        val arr = JSONArray()
        for (l in lote) {
            arr.put(
                JSONObject().put("idLocal", l.idLocal).put("codEmpresa", l.empresa).put("codDeposito", l.deposito)
                    .put("corredor", l.corredor).put("codItem", l.codItem).put("mascara", l.mascara).put("qtd", l.qtd).put("nrContagem", l.nr)
                    .put("contador", l.contador).put("dispositivo", android.os.Build.MODEL)
                    .put("naoCadastrado", l.naoCad).put("descDigitada", l.desc ?: JSONObject.NULL)
                    .put("cancelado", l.cancelado).put("dtRegistro", l.dtRegistro)
            )
        }
        val resp = JSONObject(chamar("POST", "/api/inventario/sync", JSONObject().put("lancamentos", arr).toString()))
        val res = resp.getJSONArray("resultados")
        return (0 until res.length()).map {
            val o = res.getJSONObject(it)
            ResultadoSync(o.getString("idLocal"), o.getString("status"), if (o.has("motivo")) o.getString("motivo") else null)
        }
    }
}
