package br.com.getsu.contagem

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

/** Item da base local (so descricao e unidade: o app nunca recebe saldo do ERP). mascara = "-" quando nao e' configuravel. */
class Item(val empresa: Int, val cod: String, val mascara: String, val descricao: String, val unidade: String)

/** Sugestao mostrada enquanto o contador digita o codigo. */
class Sugestao(val cod: String, val descricao: String)

const val SEM_MASCARA = "-"

/** sync: 0 = pendente, 1 = sincronizado, 2 = recusado pelo servidor (ver motivo). */
class Lanc(
    val idLocal: String, val empresa: Int, val deposito: String, val corredor: String, val codItem: String,
    val mascara: String, val qtd: Double, val nr: Int, val contador: String, val naoCad: Boolean, val desc: String?,
    val cancelado: Boolean, val dtRegistro: String, val sync: Int, val motivo: String?
)

class Db(ctx: Context) : SQLiteOpenHelper(ctx, "contagem.db", null, 2) {

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE item (empresa INTEGER NOT NULL, cod TEXT NOT NULL, mascara TEXT NOT NULL DEFAULT '-', " +
                "descricao TEXT NOT NULL, unidade TEXT, PRIMARY KEY (empresa, cod, mascara))"
        )
        db.execSQL(
            "CREATE TABLE lancamento (id_local TEXT PRIMARY KEY, empresa INTEGER NOT NULL, deposito TEXT NOT NULL, " +
                "corredor TEXT NOT NULL, cod_item TEXT NOT NULL, mascara TEXT NOT NULL DEFAULT '-', " +
                "qtd REAL NOT NULL, nr INTEGER NOT NULL, " +
                "contador TEXT NOT NULL, nao_cad INTEGER NOT NULL DEFAULT 0, descricao TEXT, " +
                "cancelado INTEGER NOT NULL DEFAULT 0, dt_registro TEXT NOT NULL, " +
                "sync INTEGER NOT NULL DEFAULT 0, motivo TEXT)"
        )
        db.execSQL("CREATE INDEX ix_lanc_sessao ON lancamento (empresa, deposito, corredor, nr, contador)")
        db.execSQL("CREATE INDEX ix_lanc_sync ON lancamento (sync)")
    }

    override fun onUpgrade(db: SQLiteDatabase, antiga: Int, nova: Int) {
        if (antiga < 2) {
            // v2: mascara. Os lancamentos ficam (mascara '-'); a base de itens e' baixada de novo.
            db.execSQL("DROP TABLE IF EXISTS item")
            db.execSQL(
                "CREATE TABLE item (empresa INTEGER NOT NULL, cod TEXT NOT NULL, mascara TEXT NOT NULL DEFAULT '-', " +
                    "descricao TEXT NOT NULL, unidade TEXT, PRIMARY KEY (empresa, cod, mascara))"
            )
            db.execSQL("ALTER TABLE lancamento ADD COLUMN mascara TEXT NOT NULL DEFAULT '-'")
        }
    }

    // ---- base de itens ---------------------------------------------------------------------------------------

    fun substituirItens(empresa: Int, itens: List<Item>) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("item", "empresa = ?", arrayOf(empresa.toString()))
            val st = db.compileStatement("INSERT OR REPLACE INTO item (empresa, cod, mascara, descricao, unidade) VALUES (?,?,?,?,?)")
            for (i in itens) {
                st.clearBindings()
                st.bindLong(1, i.empresa.toLong())
                st.bindString(2, i.cod)
                st.bindString(3, i.mascara)
                st.bindString(4, i.descricao)
                st.bindString(5, i.unidade)
                st.executeInsert()
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun contarItens(empresa: Int): Int =
        readableDatabase.rawQuery("SELECT COUNT(DISTINCT cod) FROM item WHERE empresa = ?", arrayOf(empresa.toString())).use {
            if (it.moveToFirst()) it.getInt(0) else 0
        }

    fun buscarItem(empresa: Int, codigo: String): Item? =
        readableDatabase.rawQuery(
            "SELECT empresa, cod, '-', descricao, unidade FROM item WHERE empresa = ? AND UPPER(cod) = UPPER(?) LIMIT 1",
            arrayOf(empresa.toString(), codigo.trim())
        ).use {
            if (it.moveToFirst()) Item(it.getInt(0), it.getString(1), it.getString(2), it.getString(3), it.getString(4) ?: "") else null
        }

    /** Mascaras do item (vazio = item comum). Se existir alguma, o contador e' obrigado a escolher uma. */
    fun mascarasDoItem(empresa: Int, cod: String): List<String> =
        readableDatabase.rawQuery(
            "SELECT mascara FROM item WHERE empresa = ? AND cod = ? AND mascara <> '-' ORDER BY mascara",
            arrayOf(empresa.toString(), cod)
        ).use { c -> generateSequence { if (c.moveToNext()) c.getString(0) else null }.toList() }

    /**
     * Sugestoes enquanto digita (busca parcial): 1) codigos que comecam com o texto; 2) codigos que o CONTEM em qualquer
     * ponto, ignorando os pontos (digitar 3052 acha 30.010.3052; 30010 acha 30.010.xxxx), a partir de 2 caracteres;
     * 3) descricao que o contem, a partir de 3.
     */
    fun sugestoes(empresa: Int, texto: String, limite: Int): List<Sugestao> {
        val t = texto.trim()
        if (t.isEmpty()) return emptyList()
        val semPonto = "INSTR(REPLACE(UPPER(cod), '.', ''), REPLACE(UPPER(?), '.', '')) > 0"
        return readableDatabase.rawQuery(
            "SELECT cod, MIN(descricao) FROM item WHERE empresa = ? AND " +
                "(SUBSTR(UPPER(cod), 1, ?) = UPPER(?) OR (LENGTH(?) >= 2 AND $semPonto) OR (LENGTH(?) >= 3 AND INSTR(UPPER(descricao), UPPER(?)) > 0)) " +
                "GROUP BY cod ORDER BY CASE WHEN SUBSTR(UPPER(cod), 1, ?) = UPPER(?) THEN 0 WHEN $semPonto THEN 1 ELSE 2 END, cod LIMIT $limite",
            arrayOf(empresa.toString(), t.length.toString(), t, t, t, t, t, t.length.toString(), t, t)
        ).use { c -> generateSequence { if (c.moveToNext()) Sugestao(c.getString(0), c.getString(1) ?: "") else null }.toList() }
    }

    // ---- lancamentos -----------------------------------------------------------------------------------------

    fun inserir(l: Lanc) {
        val v = ContentValues()
        v.put("id_local", l.idLocal); v.put("empresa", l.empresa); v.put("deposito", l.deposito)
        v.put("corredor", l.corredor); v.put("cod_item", l.codItem); v.put("mascara", l.mascara)
        v.put("qtd", l.qtd); v.put("nr", l.nr)
        v.put("contador", l.contador); v.put("nao_cad", if (l.naoCad) 1 else 0); v.put("descricao", l.desc)
        v.put("cancelado", if (l.cancelado) 1 else 0); v.put("dt_registro", l.dtRegistro)
        v.put("sync", l.sync); v.put("motivo", l.motivo)
        writableDatabase.insertOrThrow("lancamento", null, v)
    }

    /** Cancelar nunca apaga: marca e volta para a fila (o servidor tambem so marca). */
    fun cancelar(idLocal: String) {
        val v = ContentValues()
        v.put("cancelado", 1); v.put("sync", 0); v.putNull("motivo")
        writableDatabase.update("lancamento", v, "id_local = ?", arrayOf(idLocal))
    }

    fun registrarResultado(idLocal: String, sync: Int, motivo: String?) {
        val v = ContentValues()
        v.put("sync", sync)
        if (motivo == null) v.putNull("motivo") else v.put("motivo", motivo)
        writableDatabase.update("lancamento", v, "id_local = ?", arrayOf(idLocal))
    }

    private fun ler(c: android.database.Cursor) = Lanc(
        c.getString(0), c.getInt(1), c.getString(2), c.getString(3), c.getString(4), c.getString(14) ?: SEM_MASCARA,
        c.getDouble(5), c.getInt(6), c.getString(7), c.getInt(8) == 1, c.getString(9), c.getInt(10) == 1,
        c.getString(11), c.getInt(12), c.getString(13)
    )

    private val colunas =
        "id_local, empresa, deposito, corredor, cod_item, qtd, nr, contador, nao_cad, descricao, cancelado, dt_registro, sync, motivo, mascara"

    fun pendentes(limite: Int): List<Lanc> =
        readableDatabase.rawQuery(
            "SELECT $colunas FROM lancamento WHERE sync = 0 ORDER BY dt_registro LIMIT $limite", null
        ).use { c -> generateSequence { if (c.moveToNext()) ler(c) else null }.toList() }

    fun recusados(): List<Lanc> =
        readableDatabase.rawQuery(
            "SELECT $colunas FROM lancamento WHERE sync = 2 ORDER BY dt_registro DESC", null
        ).use { c -> generateSequence { if (c.moveToNext()) ler(c) else null }.toList() }

    fun todos(): List<Lanc> =
        readableDatabase.rawQuery("SELECT $colunas FROM lancamento ORDER BY dt_registro", null)
            .use { c -> generateSequence { if (c.moveToNext()) ler(c) else null }.toList() }

    fun contar(sync: Int): Int =
        readableDatabase.rawQuery("SELECT COUNT(*) FROM lancamento WHERE sync = ?", arrayOf(sync.toString())).use {
            if (it.moveToFirst()) it.getInt(0) else 0
        }

    fun contarTodos(): Int =
        readableDatabase.rawQuery("SELECT COUNT(*) FROM lancamento", null).use { if (it.moveToFirst()) it.getInt(0) else 0 }

    /** Ultimos lancamentos da sessao (mesma empresa, deposito, corredor, contagem e contador). */
    fun ultimos(s: Sessao, limite: Int): List<Lanc> =
        readableDatabase.rawQuery(
            "SELECT $colunas FROM lancamento WHERE empresa = ? AND deposito = ? AND corredor = ? AND nr = ? " +
                "AND contador = ? ORDER BY dt_registro DESC LIMIT $limite",
            arrayOf(s.empresa.toString(), s.deposito, s.corredor, s.nr.toString(), s.contador)
        ).use { c -> generateSequence { if (c.moveToNext()) ler(c) else null }.toList() }

    /** RF08: total ativo que o proprio contador ja lancou para o item neste corredor e nesta contagem. */
    fun totalDoItem(s: Sessao, codItem: String, mascara: String): Double =
        readableDatabase.rawQuery(
            "SELECT COALESCE(SUM(qtd), 0) FROM lancamento WHERE empresa = ? AND deposito = ? AND corredor = ? " +
                "AND nr = ? AND contador = ? AND cancelado = 0 AND UPPER(cod_item) = UPPER(?) AND mascara = ?",
            arrayOf(s.empresa.toString(), s.deposito, s.corredor, s.nr.toString(), s.contador, codItem, mascara)
        ).use { if (it.moveToFirst()) it.getDouble(0) else 0.0 }

    /** RF03 (copia local da regra do servidor): este contador ja fez a outra contagem neste corredor? */
    fun jaFezContagem(s: Sessao, nrOutro: Int): Boolean =
        readableDatabase.rawQuery(
            "SELECT 1 FROM lancamento WHERE empresa = ? AND deposito = ? AND corredor = ? AND nr = ? " +
                "AND contador = ? AND cancelado = 0 LIMIT 1",
            arrayOf(s.empresa.toString(), s.deposito, s.corredor, nrOutro.toString(), s.contador)
        ).use { it.moveToFirst() }
}
