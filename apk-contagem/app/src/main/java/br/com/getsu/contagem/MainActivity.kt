package br.com.getsu.contagem

import android.app.Activity
import android.app.AlertDialog
import android.content.ContentValues
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.inputmethod.EditorInfo
import android.content.Intent
import android.widget.ArrayAdapter
import android.widget.AutoCompleteTextView
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import com.google.zxing.integration.android.IntentIntegrator

class MainActivity : Activity() {

    private lateinit var db: Db
    private lateinit var store: Store
    private lateinit var conteudo: FrameLayout
    private lateinit var abas: List<TextView>
    private val handler = Handler(Looper.getMainLooper())
    private val nomesAbas = listOf("Lançar", "Histórico", "Sincronizar", "Sessão")
    private var abaAtual = 0

    // estado da tela de lancamento
    private var itemAtual: Item? = null
    private var naoCad = false
    private var descNaoCad: String? = null

    // estado da sincronizacao
    @Volatile private var sincronizando = false
    private var mensagem: String = ""
    private val empresas = listOf(1, 3, 5)  // [ABERTO no SDD] quais empresas entram; o servidor aceita 1, 3 e 5

    private val ciclo = object : Runnable {
        override fun run() {
            if (db.contar(0) > 0 && store.servidor.isNotEmpty()) sincronizar(silencioso = true)
            handler.postDelayed(this, 60000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // tema do app (mesmo do Gerenciador): escolhido em Sessao; define tambem o tema dos dialogos/spinners
        val escuro = Store(this).tema != "light"
        Cor.aplicar(escuro)
        setTheme(if (escuro) android.R.style.Theme_Material_NoActionBar else android.R.style.Theme_Material_Light_NoActionBar)
        super.onCreate(savedInstanceState)
        db = Db(this)
        store = Store(this)
        window.statusBarColor = Cor.fundo
        window.navigationBarColor = Cor.cartao

        val raiz = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(Cor.fundo) }
        conteudo = FrameLayout(this)
        raiz.addView(conteudo, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        val barra = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setBackgroundColor(Cor.cartao) }
        abas = nomesAbas.mapIndexed { i, nome ->
            TextView(this).apply {
                text = nome
                textSize = 14f
                gravity = Gravity.CENTER
                setPadding(0, dp(16), 0, dp(16))
                setOnClickListener { mostrar(i) }
            }.also { barra.addView(it, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)) }
        }
        raiz.addView(barra)
        // Android 15+ desenha o app por baixo das barras do sistema: reserva o espaco delas (e do teclado)
        raiz.setOnApplyWindowInsetsListener { v, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime() or WindowInsets.Type.displayCutout())
                v.setPadding(i.left, i.top, i.right, i.bottom)
            } else {
                @Suppress("DEPRECATION")
                v.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            }
            if (Build.VERSION.SDK_INT >= 30) WindowInsets.CONSUMED else insets
        }
        setContentView(raiz)
        // so depois do setContentView: antes disso o DecorView ainda nao existe e insetsController e null/estoura
        if (Build.VERSION.SDK_INT >= 30) {
            val claro = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(if (escuro) 0 else claro, claro)
        }
        raiz.requestApplyInsets()

        mostrar(if (store.sessao == null) 3 else 0)
    }

    override fun onResume() {
        super.onResume()
        handler.postDelayed(ciclo, 15000)
    }

    override fun onPause() {
        super.onPause()
        handler.removeCallbacks(ciclo)
    }

    private fun mostrar(i: Int) {
        if (i != 3 && store.sessao == null) {
            Toast.makeText(this, "Informe a sessão primeiro.", Toast.LENGTH_SHORT).show()
            return mostrar(3)
        }
        abaAtual = i
        // Na aba Lancar a tela nao apaga (flag da janela: nao precisa de permissao e some sozinho ao sair do app)
        if (i == 0) window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        abas.forEachIndexed { k, t ->
            t.setTextColor(if (k == i) Cor.primaria else Cor.suave)
            t.setTypeface(null, if (k == i) android.graphics.Typeface.BOLD else android.graphics.Typeface.NORMAL)
        }
        conteudo.removeAllViews()
        conteudo.addView(
            when (i) { 0 -> telaLancar(); 1 -> telaHistorico(); 2 -> telaSync(); else -> telaSessao() }
        )
    }

    private fun rolagem(bloco: LinearLayout): ScrollView = ScrollView(this).apply {
        isFillViewport = true
        bloco.setPadding(dp(16), dp(14), dp(16), dp(24))
        addView(bloco, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
    }

    private fun coluna() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

    private fun agora(): String = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).format(Date())

    private fun fmtQtd(d: Double): String =
        if (d == Math.floor(d) && Math.abs(d) < 1e12) d.toLong().toString() else d.toString().replace('.', ',')

    private fun avisar(titulo: String, texto: String) {
        AlertDialog.Builder(this).setTitle(titulo).setMessage(texto).setPositiveButton("OK", null).show()
    }

    // ====================================================================================================
    // Sessao (RF01, RF02, RF03)
    // ====================================================================================================
    private fun telaSessao(): View {
        val c = coluna()
        c.addView(titulo("Sessão"))
        val atual = store.sessao
        if (store.servidor.isEmpty()) {
            c.addView(faixa("Servidor não configurado. A TI deve configurar em \"Área da TI\".", Cor.aviso, Cor.avisoFundo))
        }

        c.addView(rotulo("Seu nome"))
        val nome = campo("Nome do contador", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS)
        nome.setText(atual?.contador ?: store.ultimoNome)
        c.addView(nome)

        c.addView(rotulo("Empresa"))
        val spEmp = Spinner(this)
        spEmp.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_dropdown_item, empresas.map { store.nomeEmpresa(it) })
        spEmp.setSelection(empresas.indexOf(atual?.empresa ?: store.empresaPadrao).coerceAtLeast(0))
        c.addView(spEmp, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56)))
        // Nomes das empresas: baixa em segundo plano ao abrir a tela (se o servidor ja esta definido) e refaz a lista
        if (store.servidor.isNotEmpty()) Thread {
            try {
                store.salvarEmpresas(Api(store.servidor, store.chave).empresas())
                runOnUiThread {
                    val pos = spEmp.selectedItemPosition
                    spEmp.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_dropdown_item, empresas.map { store.nomeEmpresa(it) })
                    spEmp.setSelection(pos)
                }
                // Depositos de todas as empresas, para a tela Lancar escolher mesmo sem rede
                for (e in empresas) try { store.salvarDepositos(e, Api(store.servidor, store.chave).depositos(e)) } catch (x: Exception) { }
            } catch (e: Exception) { /* sem rede: fica com o nome guardado ou "Empresa N" */ }
        }.start()


        c.addView(botao("Salvar sessão e contar") {
            val nomeNorm = nome.text.toString().trim().replace(Regex("\\s+"), " ").uppercase()
            val emp = empresas[spEmp.selectedItemPosition]
            val d = if (atual != null && atual.empresa == emp) atual.deposito else ""  // trocar de empresa zera o deposito
            val nr = atual?.nr ?: 1
            val erro = when {
                nomeNorm.isEmpty() -> "Informe seu nome."
                nomeNorm.length > 60 -> "Nome com mais de 60 caracteres."
                else -> null
            }
            if (erro != null) return@botao avisar("Sessão incompleta", erro)

            // Mantem o corredor aberto se nada da sessao mudou; qualquer mudanca exige ler o QR do corredor de novo
            val mesma = atual != null && atual.contador == nomeNorm && atual.empresa == emp && atual.deposito == d && atual.nr == nr
            val nova = Sessao(nomeNorm, emp, d, if (mesma) atual!!.corredor else "", nr, if (mesma) atual!!.fechado else false)
            store.ultimoNome = nomeNorm
            store.empresaPadrao = emp
            store.sessao = nova
            itemAtual = null; naoCad = false; descNaoCad = null
            if (db.contarItens(emp) == 0) {
                Toast.makeText(this, "A base de itens está vazia. Use Sincronizar > Atualizar base.", Toast.LENGTH_LONG).show()
            }
            mostrar(0)
        })
        // Servidor e chave ficam atras do PIN da TI
        c.addView(botao("Tema: ${if (Cor.escuro) "Escuro" else "Claro"} (tocar para trocar)", principal = false) {
            store.tema = if (Cor.escuro) "light" else "dark"
            recreate()
        }.apply { (layoutParams as LinearLayout.LayoutParams).topMargin = dp(28) })
        c.addView(botao("Área da TI", principal = false) { acessoSupervisor() })
        return rolagem(c)
    }

    // ====================================================================================================
    // Lancamento (RF04 a RF08) + mascara obrigatoria para item configuravel
    // ====================================================================================================
    private fun telaLancar(): View {
        val s = store.sessao!!
        val c = coluna()
        c.addView(titulo("Lançar contagem"))
        c.addView(faixa(s.resumo, Cor.primaria, Cor.infoFundo))
        val pend = texto("", 13f, Cor.suave)
        c.addView(pend)

        // Corredor: so se lanca com um corredor aberto (QR da prateleira); fechar envia tudo ao servidor
        val linhaCor = linhaHorizontal()
        val bFechar = botao("Fechar corredor", principal = false) { fecharCorredor() }
        val bNovo = botao("Iniciar novo corredor") { iniciarCorredor() }
        for (b in listOf(bFechar, bNovo)) {
            b.textSize = 15f
            b.layoutParams = LinearLayout.LayoutParams(0, dp(58), 1f).apply { marginEnd = dp(if (b === bFechar) 10 else 0) }
        }
        bFechar.isEnabled = s.corredorAberto
        bFechar.alpha = if (s.corredorAberto) 1f else 0.4f
        linhaCor.addView(bFechar); linhaCor.addView(bNovo)
        // A margem fica na linha (e nao nos botoes): dentro de uma linha horizontal ela cortava o fundo dos botoes
        linhaCor.layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(10) }
        if (!s.corredorAberto) c.addView(linhaCor)
        if (!s.corredorAberto) {
            c.addView(botoesDepositoContagem(s))
            c.addView(faixa(
                if (s.corredor.isEmpty()) "Nenhum corredor aberto. Toque em \"Iniciar novo corredor\" e leia o QR da prateleira."
                else "Corredor ${s.corredor} fechado. Para continuar, inicie um novo corredor.",
                Cor.aviso, Cor.avisoFundo
            ).apply { (layoutParams as? LinearLayout.LayoutParams ?: LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)).let { lp -> lp.topMargin = dp(10); layoutParams = lp } })
            c.addView(botao("Sem câmera? Digitar o código do corredor", principal = false) { digitarCorredor() }
                .apply { (layoutParams as LinearLayout.LayoutParams).height = dp(46) })
            return rolagem(c)
        }

        c.addView(rotulo("Código do item"))
        val linhaCod = linhaHorizontal()
        val codigo = AutoCompleteTextView(this).apply {
            hint = "Código (ou parte da descrição)"
            inputType = tipoCodigo(store.tecladoNumerico)
            textSize = 20f
            setTextColor(Cor.texto)
            setSingleLine(true)
            threshold = 1
            imeOptions = EditorInfo.IME_ACTION_NEXT
            background = fundoArredondado(Cor.cartao, Cor.linha)
            setPadding(dp(14), 0, dp(14), 0)
            setAdapter(SugestaoAdapter(this@MainActivity) { texto -> db.sugestoes(s.empresa, texto, 40) })
        }
        codigo.setTextColor(Cor.texto)
        val bTec = Button(this).apply {
            isAllCaps = false; textSize = 14f; setTextColor(Cor.primaria)
            background = fundoArredondado(Cor.cartao, Cor.primaria)
            text = if (store.tecladoNumerico) "ABC" else "123"
            setOnClickListener {
                store.tecladoNumerico = !store.tecladoNumerico
                text = if (store.tecladoNumerico) "ABC" else "123"
                codigo.inputType = tipoCodigo(store.tecladoNumerico)
                codigo.setSelection(codigo.text.length)
                codigo.requestFocus()
            }
        }
        linhaCod.addView(codigo, LinearLayout.LayoutParams(0, dp(56), 1f))
        linhaCod.addView(bTec, LinearLayout.LayoutParams(dp(64), dp(56)).apply { marginStart = dp(8) })
        c.addView(linhaCod)

        val cartaoItem = coluna()
        c.addView(cartaoItem)
        val blocoMascara = coluna()
        c.addView(blocoMascara)
        val jaContou = texto("", 15f, Cor.suave)
        c.addView(jaContou)

        c.addView(rotulo("Quantidade"))
        val qtd = campo("0", InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL)
        qtd.imeOptions = EditorInfo.IME_ACTION_DONE
        c.addView(qtd)

        var mascarasItem: List<String> = emptyList()
        var mascaraSel: String? = null

        fun atualizarPendentes() { pend.text = "Pendentes de envio: ${db.contar(0)}" }

        fun atualizarJaContou() {
            val it = itemAtual
            if (it == null) { jaContou.text = ""; return }
            if (mascarasItem.isNotEmpty() && mascaraSel == null) { jaContou.text = ""; return }
            val total = db.totalDoItem(s, it.cod, mascaraSel ?: SEM_MASCARA)
            jaContou.text = if (total > 0) "Você já contou ${fmtQtd(total)} aqui" else ""
        }

        fun montarMascara() {
            blocoMascara.removeAllViews()
            mascaraSel = null
            if (mascarasItem.isEmpty()) return
            blocoMascara.addView(rotulo("Máscara (obrigatória para este item)"))
            val opcoes = if (mascarasItem.size == 1) mascarasItem else listOf("Selecione a máscara…") + mascarasItem
            val sp = Spinner(this, Spinner.MODE_DIALOG)
            sp.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_dropdown_item, opcoes)
            sp.background = fundoArredondado(Cor.cartao, Cor.linha)
            sp.onItemSelectedListener = object : android.widget.AdapterView.OnItemSelectedListener {
                override fun onItemSelected(p: android.widget.AdapterView<*>?, v: View?, pos: Int, id: Long) {
                    mascaraSel = if (mascarasItem.size == 1) mascarasItem[0] else if (pos == 0) null else mascarasItem[pos - 1]
                    atualizarJaContou()
                }
                override fun onNothingSelected(p: android.widget.AdapterView<*>?) {}
            }
            blocoMascara.addView(sp, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56)))
        }

        fun mostrarItem() {
            cartaoItem.removeAllViews()
            val it = itemAtual
            when {
                it != null -> {
                    cartaoItem.addView(faixa("${it.descricao}\nUnidade: ${it.unidade.ifEmpty { "-" }}", Cor.ok, Cor.okFundo))
                    atualizarJaContou()
                }
                naoCad -> {
                    cartaoItem.addView(faixa("ITEM NÃO CADASTRADO\n$descNaoCad", Cor.aviso, Cor.avisoFundo))
                    jaContou.text = ""
                }
                codigo.text.isNotBlank() -> {
                    cartaoItem.addView(faixa("Código não encontrado na base.", Cor.erro, Cor.erroFundo))
                    cartaoItem.addView(botao("Registrar como não cadastrado", principal = false) {
                        val d = EditText(this).apply { hint = "Descrição do que você vê"; setSingleLine(true) }
                        AlertDialog.Builder(this).setTitle("Item não cadastrado").setView(d)
                            .setPositiveButton("Usar") { _, _ ->
                                val t = d.text.toString().trim()
                                if (t.isEmpty()) {
                                    avisar("Descrição obrigatória", "Informe uma descrição para o responsável revisar.")
                                } else {
                                    naoCad = true; descNaoCad = t.take(200); mostrarItem(); qtd.requestFocus()
                                }
                            }.setNegativeButton("Cancelar", null).show()
                    })
                    jaContou.text = ""
                }
                else -> jaContou.text = ""
            }
        }

        fun validarCodigo() {
            val t = codigo.text.toString().trim()
            itemAtual = if (t.isEmpty()) null else db.buscarItem(s.empresa, t)
            if (itemAtual != null) naoCad = false
            mascarasItem = itemAtual?.let { db.mascarasDoItem(s.empresa, it.cod) } ?: emptyList()
            montarMascara()
            mostrarItem()
            if (itemAtual != null) { codigo.dismissDropDown(); if (mascarasItem.isEmpty()) qtd.requestFocus() }
        }

        codigo.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(x: CharSequence?, a: Int, b: Int, c2: Int) {}
            override fun onTextChanged(x: CharSequence?, a: Int, b: Int, c2: Int) {}
            override fun afterTextChanged(e: Editable?) {
                itemAtual = null; naoCad = false; descNaoCad = null
                mascarasItem = emptyList(); mascaraSel = null
                cartaoItem.removeAllViews(); blocoMascara.removeAllViews(); jaContou.text = ""
            }
        })
        codigo.setOnItemClickListener { _, _, _, _ -> validarCodigo() }
        codigo.setOnEditorActionListener { _, _, _ -> codigo.dismissDropDown(); validarCodigo(); true }

        fun confirmar() {
            if (itemAtual == null && !naoCad) validarCodigo()
            if (itemAtual == null && !naoCad) return avisar("Item", "Informe um código válido ou registre como não cadastrado.")
            if (mascarasItem.isNotEmpty() && mascaraSel == null) {
                return avisar("Máscara obrigatória", "Este item é configurável: escolha a máscara antes de confirmar.")
            }
            val bruto = qtd.text.toString().trim().replace(',', '.')
            val q = bruto.toDoubleOrNull() ?: return avisar("Quantidade", "Informe a quantidade.")
            if (q < 0 || q > 999_999_999) return avisar("Quantidade", "Quantidade fora do limite.")
            if (Math.round(q * 1000) / 1000.0 != q) return avisar("Quantidade", "Use no máximo 3 casas decimais.")
            val cod = itemAtual?.cod ?: codigo.text.toString().trim().uppercase().take(30)
            val masc = if (naoCad) SEM_MASCARA else (mascaraSel ?: SEM_MASCARA)
            db.inserir(
                Lanc(UUID.randomUUID().toString(), s.empresa, s.deposito, s.corredor, cod, masc, q, s.nr, s.contador,
                    naoCad, if (naoCad) descNaoCad else null, false, agora(), 0, null)
            )
            Toast.makeText(this, "Lançado: $cod" + (if (masc != SEM_MASCARA) " ($masc)" else "") + " = ${fmtQtd(q)}", Toast.LENGTH_SHORT).show()
            itemAtual = null; naoCad = false; descNaoCad = null
            qtd.setText("")
            codigo.setText("")
            if (!store.tecladoNumerico) { store.tecladoNumerico = true; bTec.text = "ABC"; codigo.inputType = tipoCodigo(true) }
            atualizarPendentes()
            codigo.requestFocus()
        }
        qtd.setOnEditorActionListener { _, _, _ -> confirmar(); true }
        c.addView(botao("Confirmar") { confirmar() })
        c.addView(linhaCor)  // Fechar corredor / Iniciar novo corredor ficam abaixo de Confirmar
        c.addView(botoesDepositoContagem(s))

        atualizarPendentes()
        return rolagem(c)
    }

    // ====================================================================================================
    // Area do supervisor: servidor e chave atras de PIN (evita que alguem mude o IP sem querer)
    // ====================================================================================================
    /** PIN fixo do supervisor (protege servidor e chave contra troca sem querer; nao e' seguranca forte). */
    private val pinSupervisor = "197312"

    private fun acessoSupervisor() {
        val caixa = coluna().apply { setPadding(dp(20), dp(8), dp(20), 0) }
        val pin = campo("PIN", InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD)
        caixa.addView(pin)
        AlertDialog.Builder(this).setTitle("Área da TI").setView(caixa)
            .setPositiveButton("Entrar") { _, _ ->
                if (pin.text.toString() == pinSupervisor) configurarConexao() else avisar("PIN", "PIN incorreto.")
            }.setNegativeButton("Cancelar", null).show()
    }

    private fun configurarConexao() {
        val caixa = coluna().apply { setPadding(dp(20), dp(8), dp(20), 0) }
        caixa.addView(rotulo("Servidor (endereço:porta)"))
        val srv = campo("Ex.: 192.168.0.10:8000", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI)
        srv.setText(store.servidor)
        caixa.addView(srv)
        caixa.addView(rotulo("Chave do app (se houver)"))
        val chv = campo("Chave", InputType.TYPE_CLASS_TEXT)
        chv.setText(store.chave)
        caixa.addView(chv)
        AlertDialog.Builder(this).setTitle("Servidor e chave").setView(ScrollView(this).apply { addView(caixa) })
            .setPositiveButton("Salvar e testar") { _, _ ->
                store.servidor = srv.text.toString()
                store.chave = chv.text.toString()
                val api = Api(store.servidor, store.chave)
                Toast.makeText(this, "Testando o servidor…", Toast.LENGTH_SHORT).show()
                Thread {
                    val msg = try { api.saude(); "Servidor respondeu. Configuração salva." } catch (e: Exception) { "Salvo, mas o servidor não respondeu: ${e.message}" }
                    runOnUiThread { avisar("Servidor", msg); if (abaAtual == 3) mostrar(3) }
                }.start()
            }.setNegativeButton("Cancelar", null).show()
    }

    /** Depósito e Contagem trocam-se aqui (e não na Sessão, que fica só para nome, empresa e servidor). */
    private fun botoesDepositoContagem(s: Sessao): View {
        val col = coluna().apply { setPadding(0, 0, 0, 0) }
        val rotuloDep = store.depositos(s.empresa).firstOrNull { it.first == s.deposito }
            ?.let { if (it.second.isEmpty()) it.first else "${it.first} · ${it.second}" } ?: s.deposito
        col.addView(botao("Depósito: " + (if (s.deposito.isEmpty()) "escolher" else rotuloDep), principal = false) { escolherDeposito() })
        col.addView(botao("Contagem: ${s.nr}ª", principal = false) { escolherContagem() })
        return col
    }

    /** Muda um dado da sessão; qualquer mudança exige ler o QR do corredor de novo (mesma regra da Sessão). */
    private fun trocarSessao(depositoNovo: String? = null, nrNovo: Int? = null) {
        val s = store.sessao ?: return
        store.sessao = Sessao(s.contador, s.empresa, depositoNovo ?: s.deposito, "", nrNovo ?: s.nr, false)
        itemAtual = null; naoCad = false; descNaoCad = null
        mostrar(0)
    }

    private fun escolherDeposito() {
        val s = store.sessao ?: return
        val lista = store.depositos(s.empresa)
        if (lista.isEmpty()) return avisar("Depósitos", "Sem depósitos guardados. Abra a aba Sessão com o servidor ligado para baixá-los.")
        val rotulos = lista.map { if (it.second.isEmpty()) it.first else "${it.first} · ${it.second}" }.toTypedArray()
        AlertDialog.Builder(this).setTitle("Depósito").setItems(rotulos) { _, i ->
            val novo = lista[i].first
            if (novo != s.deposito) trocarSessao(depositoNovo = novo)
        }.setNegativeButton("Cancelar", null).show()
    }

    private fun escolherContagem() {
        val s = store.sessao ?: return
        AlertDialog.Builder(this).setTitle("Contagem").setItems(arrayOf("1ª contagem", "2ª contagem", "3ª contagem")) { _, i ->
            if (i + 1 != s.nr) trocarSessao(nrNovo = i + 1)
        }.setNegativeButton("Cancelar", null).show()
    }

    // ====================================================================================================
    // Corredores: QR da prateleira (MZC|<corredor>). Abrir exige ler o QR; fechar envia tudo ao servidor.
    // ====================================================================================================
    private fun tipoCodigo(numerico: Boolean): Int =
        if (numerico) InputType.TYPE_CLASS_PHONE  // teclado numerico que aceita ponto e hifen (codigos como 30.010.1816)
        else InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS

    private fun iniciarCorredor() {
        val s = store.sessao ?: return
        if (s.deposito.isEmpty()) return avisar("Depósito", "Escolha o depósito antes de iniciar o corredor.")
        if (s.corredorAberto) {
            return avisar("Corredor aberto", "Feche o corredor ${s.corredor} antes de iniciar outro. Fechar envia os lançamentos ao servidor.")
        }
        IntentIntegrator(this)
            .setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
            .setPrompt("Aponte para o QR da prateleira do corredor")
            .setBeepEnabled(true)
            .setOrientationLocked(true)
            .initiateScan()
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        val r = IntentIntegrator.parseActivityResult(requestCode, resultCode, data)
        if (r != null) {
            val txt = r.contents ?: return  // cancelou
            val cod = lerQrCorredor(txt)
            if (cod == null) avisar("QR inválido", "Este não é um QR de corredor. Use a folha de corredores impressa pelo responsável.")
            else abrirCorredor(cod)
            return
        }
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
    }

    /** QR do corredor: MZC|<corredor>. Devolve o corredor normalizado ou null. */
    private fun lerQrCorredor(txt: String): String? {
        val p = txt.trim().split("|")
        if (p.size != 2 || p[0].uppercase() != "MZC") return null
        val cod = p[1].trim().uppercase()
        return if (cod.isEmpty() || cod.length > 20) null else cod
    }

    private fun digitarCorredor() {
        val e = EditText(this).apply { hint = "Código impresso na folha (ex.: A1)"; setSingleLine(true); inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS }
        AlertDialog.Builder(this).setTitle("Digitar corredor").setView(e)
            .setPositiveButton("Abrir") { _, _ ->
                val cod = e.text.toString().trim().uppercase()
                if (cod.isEmpty() || cod.length > 20) avisar("Corredor", "Código inválido.") else abrirCorredor(cod)
            }.setNegativeButton("Cancelar", null).show()
    }

    private fun abrirCorredor(cod: String) {
        val s = store.sessao ?: return
        val nova = Sessao(s.contador, s.empresa, s.deposito, cod, s.nr, false)
        // RF03: a mesma pessoa nao faz a 1a e a 2a contagem do mesmo corredor (o servidor confere de novo)
        if (s.nr in 1..2 && db.jaFezContagem(nova, 3 - s.nr)) {
            return avisar("Não permitido", "${s.contador} já fez a ${3 - s.nr}ª contagem do corredor $cod. A 1ª e a 2ª precisam ser feitas por pessoas diferentes.")
        }
        val reabrir = db.ultimos(nova, 1).isNotEmpty()
        val iniciar = {
            store.sessao = nova
            itemAtual = null; naoCad = false; descNaoCad = null
            Toast.makeText(this, "Corredor $cod aberto.", Toast.LENGTH_SHORT).show()
            mostrar(0)
        }
        if (reabrir) {
            AlertDialog.Builder(this).setTitle("Corredor já contado")
                .setMessage("Você já tem lançamentos no corredor $cod nesta contagem. Reabrir e continuar somando?")
                .setPositiveButton("Reabrir") { _, _ -> iniciar() }.setNegativeButton("Voltar", null).show()
        } else iniciar()
    }

    private fun fecharCorredor() {
        val s = store.sessao ?: return
        if (!s.corredorAberto) return
        AlertDialog.Builder(this).setTitle("Fechar corredor ${s.corredor}?")
            .setMessage("Os lançamentos serão enviados ao servidor agora. Depois de fechar, só dá para lançar iniciando um novo corredor.")
            .setPositiveButton("Fechar e enviar") { _, _ ->
                store.sessao = Sessao(s.contador, s.empresa, s.deposito, s.corredor, s.nr, true)
                itemAtual = null; naoCad = false; descNaoCad = null
                mostrar(0)
                sincronizar(silencioso = false) { enviados, recusados, falha ->
                    val msg = if (falha != null) "Corredor ${s.corredor} fechado, mas o envio falhou: $falha\nOs lançamentos continuam salvos no celular e serão reenviados (veja a aba Sincronizar)."
                    else "Corredor ${s.corredor} fechado. Enviados: $enviados" + (if (recusados > 0) " · Recusados: $recusados (veja a aba Sincronizar)" else "") + "."
                    avisar(if (falha != null) "Fechado, não enviado" else "Corredor fechado", msg)
                }
            }.setNegativeButton("Voltar", null).show()
    }

    // ====================================================================================================
    // Historico (RF09, RF10)
    // ====================================================================================================
    private fun telaHistorico(): View {
        val s = store.sessao!!
        val c = coluna()
        c.addView(titulo("Últimos lançamentos"))
        c.addView(faixa(s.resumo, Cor.primaria, Cor.infoFundo))
        val lista = db.ultimos(s, 50)
        if (lista.isEmpty()) c.addView(texto("Nenhum lançamento nesta sessão.", 16f, Cor.suave).apply { setPadding(0, dp(16), 0, 0) })
        for (l in lista) {
            val card = cartao()
            val topo = linhaHorizontal()
            topo.addView(texto(l.codItem, 18f, Cor.texto, true), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            topo.addView(texto(fmtQtd(l.qtd), 20f, if (l.cancelado) Cor.suave else Cor.primaria, true))
            card.addView(topo)
            val (estado, cor) = when {
                l.cancelado -> "Cancelado" to Cor.suave
                l.sync == 1 -> "Enviado" to Cor.ok
                l.sync == 2 -> "Recusado: ${l.motivo ?: ""}" to Cor.erro
                else -> "Pendente de envio" to Cor.aviso
            }
            if (l.mascara != SEM_MASCARA) card.addView(texto(l.mascara, 13f, Cor.suave))
            card.addView(texto((if (l.naoCad) "Não cadastrado · " else "") + estado + " · " + l.dtRegistro.takeLast(8), 13f, cor))
            if (!l.cancelado) {
                card.addView(botao("Cancelar lançamento", principal = false) {
                    AlertDialog.Builder(this).setTitle("Cancelar lançamento?")
                        .setMessage("${l.codItem} = ${fmtQtd(l.qtd)}\nO registro fica marcado como cancelado; nada é apagado.")
                        .setPositiveButton("Cancelar lançamento") { _, _ -> db.cancelar(l.idLocal); mostrar(1) }
                        .setNegativeButton("Voltar", null).show()
                }.apply { layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(46)).apply { topMargin = dp(8) } })
            }
            c.addView(card)
        }
        return rolagem(c)
    }

    // ====================================================================================================
    // Sincronizacao (RF11 a RF16)
    // ====================================================================================================
    private fun telaSync(): View {
        val s = store.sessao!!
        val c = coluna()
        c.addView(titulo("Sincronização"))
        val resumo = cartao()
        resumo.addView(texto("Pendentes de envio: ${db.contar(0)}", 18f, Cor.texto, true))
        resumo.addView(texto("Enviados: ${db.contar(1)} · Recusados: ${db.contar(2)} · Total: ${db.contarTodos()}", 14f, Cor.suave))
        resumo.addView(texto("Última sincronização: ${store.ultimaSync.ifEmpty { "nunca" }}", 14f, Cor.suave))
        resumo.addView(texto("Base da empresa ${s.empresa}: ${db.contarItens(s.empresa)} itens (${store.ultimaBase.ifEmpty { "nunca baixada" }})", 14f, Cor.suave))
        c.addView(resumo)
        if (mensagem.isNotEmpty()) c.addView(faixa(mensagem, Cor.primaria, Cor.infoFundo))
        c.addView(botao(if (sincronizando) "Enviando..." else "Sincronizar agora") { sincronizar(silencioso = false) })
        c.addView(botao("Atualizar base de itens", principal = false) { atualizarBase() })
        c.addView(botao("Exportar CSV (contingência)", principal = false) { exportarCsv() })

        val rec = db.recusados()
        if (rec.isNotEmpty()) {
            c.addView(rotulo("Recusados pelo servidor"))
            for (l in rec) {
                val card = cartao()
                card.addView(texto("${l.codItem}" + (if (l.mascara != SEM_MASCARA) " (${l.mascara})" else "") + " = ${fmtQtd(l.qtd)} (${l.nr}ª · corredor ${l.corredor})", 16f, Cor.texto, true))
                card.addView(texto(l.motivo ?: "", 14f, Cor.erro))
                card.addView(botao("Cancelar este lançamento", principal = false) { db.cancelar(l.idLocal); mostrar(2) }
                    .apply { layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(46)).apply { topMargin = dp(8) } })
                c.addView(card)
            }
        }
        return rolagem(c)
    }

    private fun definirMensagem(m: String) {
        mensagem = m
        if (abaAtual == 2) mostrar(2)
    }

    private fun sincronizar(silencioso: Boolean, aoFim: ((Int, Int, String?) -> Unit)? = null) {
        if (sincronizando) {
            if (aoFim != null) handler.postDelayed({ sincronizar(silencioso, aoFim) }, 1500)
            return
        }
        if (store.servidor.isEmpty()) {
            if (!silencioso) definirMensagem("Informe o servidor na aba Sessão.")
            aoFim?.invoke(0, 0, "servidor não informado (aba Sessão)")
            return
        }
        sincronizando = true
        val api = Api(store.servidor, store.chave)
        Thread {
            var enviados = 0; var recusados = 0; var falha: String? = null
            try {
                while (true) {
                    val lote = db.pendentes(200)
                    if (lote.isEmpty()) break
                    val resultados = api.enviar(lote)
                    var avancou = 0
                    for (r in resultados) {
                        when (r.status) {
                            "ok", "duplicado", "cancelado" -> { db.registrarResultado(r.idLocal, 1, null); enviados++; avancou++ }
                            "rejeitado" -> { db.registrarResultado(r.idLocal, 2, r.motivo); recusados++; avancou++ }
                            else -> falha = r.motivo ?: "Erro no servidor."
                        }
                    }
                    if (avancou == 0) break  // nada mudou de estado: evita repetir o mesmo lote para sempre
                }
            } catch (e: ErroApi) {
                falha = e.message
            } catch (e: Exception) {
                falha = e.toString()
            }
            sincronizando = false
            runOnUiThread {
                if (falha == null) store.ultimaSync = SimpleDateFormat("dd/MM HH:mm:ss", Locale.US).format(Date())
                aoFim?.invoke(enviados, recusados, falha)
                if (!silencioso || falha == null && (enviados > 0 || recusados > 0)) {
                    definirMensagem(
                        if (falha != null) "Falha: $falha (os lançamentos continuam salvos no celular)"
                        else "Enviados: $enviados" + (if (recusados > 0) " · Recusados: $recusados" else "")
                    )
                } else if (abaAtual == 2) mostrar(2)
            }
        }.start()
        if (!silencioso) definirMensagem("Enviando...")
    }

    private fun atualizarBase() {
        val s = store.sessao!!
        if (store.servidor.isEmpty()) return definirMensagem("Informe o servidor na aba Sessão.")
        val api = Api(store.servidor, store.chave)
        definirMensagem("Baixando a base da empresa ${s.empresa}...")
        Thread {
            var msg: String
            try {
                val itens = api.itens(s.empresa)
                if (itens.isEmpty()) {
                    msg = "O servidor não tem itens para a empresa ${s.empresa}. O responsável precisa gerar a base."
                } else {
                    db.substituirItens(s.empresa, itens)
                    store.ultimaBase = SimpleDateFormat("dd/MM HH:mm", Locale.US).format(Date())
                    msg = "Base atualizada: ${itens.size} itens."
                    try { store.salvarDepositos(s.empresa, api.depositos(s.empresa)) } catch (e: ErroApi) { msg += " (depósitos não atualizados)" }
                }
            } catch (e: ErroApi) {
                msg = "Falha: ${e.message}"
            } catch (e: Exception) {
                msg = "Falha: $e"
            }
            runOnUiThread { definirMensagem(msg) }
        }.start()
    }

    private fun exportarCsv() {
        try {
            val todos = db.todos()
            val sb = StringBuilder("id_local;empresa;deposito;corredor;cod_item;mascara;qtd;contagem;contador;nao_cadastrado;descricao;cancelado;dt_registro;status\n")
            for (l in todos) {
                val st = when (l.sync) { 1 -> "enviado"; 2 -> "recusado"; else -> "pendente" }
                sb.append(listOf(
                    l.idLocal, l.empresa, l.deposito, l.corredor, l.codItem, l.mascara, fmtQtd(l.qtd), l.nr, l.contador,
                    if (l.naoCad) "S" else "N", (l.desc ?: "").replace(";", ",").replace("\n", " "),
                    if (l.cancelado) "S" else "N", l.dtRegistro, st
                ).joinToString(";")).append('\n')
            }
            val nome = "contagem_" + SimpleDateFormat("yyyyMMdd_HHmm", Locale.US).format(Date()) + ".csv"
            val bytes = ("\uFEFF" + sb).toByteArray(Charsets.UTF_8)
            if (Build.VERSION.SDK_INT >= 29) {
                val v = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, nome)
                    put(MediaStore.Downloads.MIME_TYPE, "text/csv")
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                }
                val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v) ?: throw IllegalStateException("Sem acesso a Downloads.")
                contentResolver.openOutputStream(uri)!!.use { it.write(bytes) }
            } else {
                // Android 6 a 9: grava direto na pasta Downloads (precisa da permissao de armazenamento)
                if (checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(arrayOf(android.Manifest.permission.WRITE_EXTERNAL_STORAGE), REQ_EXPORTAR)
                    return
                }
                val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                dir.mkdirs()
                java.io.File(dir, nome).writeBytes(bytes)
            }
            definirMensagem("CSV salvo em Downloads: $nome (${todos.size} linhas)")
        } catch (e: Exception) {
            definirMensagem("Falha ao exportar: $e")
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_EXPORTAR) {
            if (grantResults.isNotEmpty() && grantResults[0] == android.content.pm.PackageManager.PERMISSION_GRANTED) exportarCsv()
            else definirMensagem("Sem permissao de armazenamento: nao foi possivel salvar o CSV.")
        }
    }

    private companion object { const val REQ_EXPORTAR = 4721 }
}
