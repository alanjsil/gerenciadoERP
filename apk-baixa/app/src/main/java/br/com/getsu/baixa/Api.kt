package br.com.getsu.baixa

import android.content.Context
import org.json.JSONArray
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
    /** Último usuário do Focco que fez login (só o nome, para pré-preencher; a senha nunca é guardada). */
    var ultimoLogin: String
        get() = p.getString("ultimo_login", "") ?: ""
        set(v) = p.edit().putString("ultimo_login", v.trim()).apply()
    /** Empresa do app inteiro: versão de celular e baixa por nº de OF (a leitura do QR usa a da etiqueta). */
    var empresaId: Int
        get() = p.getInt("empresa_id", 1)
        set(v) = p.edit().putInt("empresa_id", v).apply()
    var empresaNome: String
        get() = p.getString("empresa_nome", "") ?: ""
        set(v) = p.edit().putString("empresa_nome", v).apply()
    /** "dark" ou "light" - os mesmos valores de mazi_tema da página. */
    var tema: String
        get() = p.getString("tema", "dark") ?: "dark"
        set(v) = p.edit().putString("tema", v).apply()
    val completa: Boolean get() = servidor.isNotEmpty()
}

class ApiErro(val status: Int, msg: String) : Exception(msg)

/**
 * Sessão do login do Focco, só em memória (o servidor também a guarda só em memória, por 2 h). O login só é exigido
 * para gravar a baixa: consultar OF, etiqueta e empresas não precisa. Fechar o app ou reiniciar o servidor derruba.
 */
object SessaoFocco {
    @Volatile var token: String = ""
    @Volatile var login: String = ""
    @Volatile var nome: String = ""
    @Volatile private var expiraEm: Long = 0

    val valida: Boolean get() = token.isNotEmpty() && System.currentTimeMillis() < expiraEm

    fun abrir(r: JSONObject) {
        token = r.getString("token")
        login = r.optString("login")
        nome = r.optString("nome")
        // 1 min de folga: melhor pedir o login de novo do que gravar com um token que expira no caminho
        expiraEm = System.currentTimeMillis() + (r.optLong("ttlSegundos", 7200) - 60) * 1000
    }

    fun limpar() {
        token = ""
        expiraEm = 0
    }
}

/**
 * Cliente das rotas do Gerenciador MAZI usadas pelo app (sempre chamar fora da thread de UI):
 *  - POST /api/login-focco                    usuário e senha do Focco -> token de sessão (2 h), exigido só ao gravar
 *  - GET  /api/empresas                       empresas para o seletor da tela de baixa
 *  - GET  /api/consumo-componentes/ordem      componentes (demandas DD) de uma OF
 *  - GET  /api/consumo-componentes/demanda    situação atual da demanda de um QR
 *  - POST /api/consumo-componentes/consumir   grava a baixa (requisição 110) no ERP; header X-Focco-Token
 */
class Api(private val servidor: String) {

    /** Confere usuário e senha no Focco; 401 = incorretos, 403 = inativo/bloqueado/vencido, 429 = muitas tentativas. */
    fun login(usuario: String, senha: String): JSONObject = JSONObject(
        chamar("POST", "/api/login-focco", JSONObject().put("usuario", usuario).put("senha", senha))
    )

    fun empresas(): JSONArray = JSONArray(chamar("GET", "/api/empresas", null))

    fun ordem(numOrdem: String, empresaId: Int): JSONObject = JSONObject(
        chamar("GET", "/api/consumo-componentes/ordem?num_ordem=" + enc(numOrdem) + "&empresa_id=$empresaId", null)
    )

    fun demanda(qr: String): JSONObject = JSONObject(chamar("GET", "/api/consumo-componentes/demanda?qr=" + enc(qr), null))

    /** qr != null: baixa pela etiqueta (o servidor confere a assinatura e usa a empresa do QR). */
    fun consumir(empresaId: Int, demandaId: Long, qtde: Double, qr: String?, token: String): JSONObject {
        val corpo = JSONObject()
            .put("demandaId", demandaId)
            .put("qtde", qtde)
            .put("token", token)
        if (qr != null) corpo.put("qr", qr)
        return JSONObject(chamar("POST", "/api/consumo-componentes/consumir?empresa_id=$empresaId", corpo))
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    private fun chamar(metodo: String, caminho: String, corpo: JSONObject?): String {
        val con = URL(servidor + caminho).openConnection() as HttpURLConnection
        try {
            con.requestMethod = metodo
            con.connectTimeout = 10_000
            con.readTimeout = 70_000 // a gravação tem call_timeout de 60 s no servidor
            con.setRequestProperty("Accept", "application/json")
            // só a gravação confere o token; nas leituras o servidor ignora o header
            if (SessaoFocco.token.isNotEmpty()) con.setRequestProperty("X-Focco-Token", SessaoFocco.token)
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
            if (status !in 200..299) {
                val detalhe = try { JSONObject(texto).optString("detail") } catch (e: Exception) { "" }
                throw ApiErro(status, detalhe.ifEmpty { "Erro $status do servidor." })
            }
            return texto
        } finally {
            con.disconnect()
        }
    }
}
