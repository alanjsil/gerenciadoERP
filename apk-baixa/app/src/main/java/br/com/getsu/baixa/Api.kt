package br.com.getsu.baixa

import android.content.Context
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/** Configuração salva no aparelho (SharedPreferences privadas do app). */
class Config(ctx: Context) {
    private val p = ctx.getSharedPreferences("mazi_baixa", Context.MODE_PRIVATE)
    var servidor: String
        get() = p.getString("servidor", "") ?: ""
        set(v) = p.edit().putString("servidor", v.trim().trimEnd('/')).apply()
    var operador: String
        get() = p.getString("operador", "") ?: ""
        set(v) = p.edit().putString("operador", v.trim()).apply()
    var senha: String
        get() = p.getString("senha", "") ?: ""
        set(v) = p.edit().putString("senha", v).apply()
    val completa: Boolean get() = servidor.isNotEmpty() && operador.isNotEmpty() && senha.isNotEmpty()
}

class ApiErro(val status: Int, msg: String) : Exception(msg)

/**
 * Cliente das rotas do Gerenciador MAZI usadas pelo app (sempre chamar fora da thread de UI):
 *  - POST /api/consumo-componentes/senha      confere a senha (PCP ou almoxarife)
 *  - GET  /api/consumo-componentes/demanda    situação atual da demanda do QR (prévia)
 *  - POST /api/consumo-componentes/consumir   grava a baixa (requisição 110) no ERP
 */
class Api(private val servidor: String, private val senha: String) {

    fun conferirSenha(): JSONObject = chamar("POST", "/api/consumo-componentes/senha", null)

    fun demanda(qr: String): JSONObject =
        chamar("GET", "/api/consumo-componentes/demanda?qr=" + URLEncoder.encode(qr, "UTF-8"), null)

    fun consumir(empresaId: Int, demandaId: Long, qtde: Double, operador: String, qr: String, token: String): JSONObject {
        val corpo = JSONObject()
            .put("demandaId", demandaId)
            .put("qtde", qtde)
            .put("usuario", operador)
            .put("qr", qr)
            .put("token", token)
        return chamar("POST", "/api/consumo-componentes/consumir?empresa_id=$empresaId", corpo)
    }

    private fun chamar(metodo: String, caminho: String, corpo: JSONObject?): JSONObject {
        val con = URL(servidor + caminho).openConnection() as HttpURLConnection
        try {
            con.requestMethod = metodo
            con.connectTimeout = 10_000
            con.readTimeout = 70_000 // a gravação tem call_timeout de 60 s no servidor
            con.setRequestProperty("Accept", "application/json")
            con.setRequestProperty("X-Senha-Controle", senha)
            if (corpo != null) {
                con.doOutput = true
                con.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                con.outputStream.use { it.write(corpo.toString().toByteArray(Charsets.UTF_8)) }
            } else if (metodo == "POST") {
                con.doOutput = true
                con.setFixedLengthStreamingMode(0)
                con.outputStream.close()
            }
            val status = con.responseCode
            val fluxo = if (status in 200..299) con.inputStream else con.errorStream
            val texto = fluxo?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            val json = try { JSONObject(texto) } catch (e: Exception) { JSONObject() }
            if (status !in 200..299) {
                val detalhe = json.optString("detail").ifEmpty { "Erro $status do servidor." }
                throw ApiErro(status, detalhe)
            }
            return json
        } finally {
            con.disconnect()
        }
    }
}
