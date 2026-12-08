"""Simula contagens de inventário (empresa 1) para testar o painel e os Ajustes. SOMENTE homologação.

  python scripts\\simular_contagens.py            grava as contagens direto no banco (pode rodar várias vezes)
  python scripts\\simular_contagens.py --rodadas 10   repete o plano 10x, cada rodada com itens diferentes
  python scripts\\simular_contagens.py --limpar   apaga as contagens e os aceites criados por este script

Grava com as mesmas validações do celular, sem passar pelo servidor. Precisa do saldo já congelado.
--limpar NÃO desfaz movimentos gravados no Focco pelos Ajustes.
"""
import os
import sys
import uuid
from datetime import datetime
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
EMPRESA = 1
BANCOS_PERMITIDOS = ("F3ITES", "XEPDB1")
RESERVA = "900"
MARCA = "5100da7a-"  # começo do ID_LOCAL: é por ele que o --limpar acha o que o script criou
QUEM = {1: "SIM ANA", 2: "SIM BRUNO", 3: "SIM CARLA"}

SQL_CANDIDATOS = """
SELECT s.COD_DEPOSITO, s.COD_ITEM, s.MASCARA, s.SLD_ERP
  FROM MAZI_CONSUMO.INV_SALDO s
  JOIN MAZI_CONSUMO.INV_ITEM i
    ON i.COD_EMPRESA = s.COD_EMPRESA AND i.COD_ITEM = s.COD_ITEM AND i.MASCARA = s.MASCARA
  JOIN FOCCO3I.TALMOXARIFADOS a ON a.EMPR_ID = s.COD_EMPRESA AND TRIM(a.COD_ALMOX) = s.COD_DEPOSITO
 WHERE s.COD_EMPRESA = :emp AND s.SLD_ERP >= 4
   AND NVL(a.TP_ALMOX, 'I') <> 'E' AND UPPER(a.DESCRICAO) NOT LIKE '%TERCEIR%'
   AND NOT EXISTS (SELECT 1 FROM MAZI_CONSUMO.INV_CONTAGEM c
                    WHERE c.COD_EMPRESA = s.COD_EMPRESA AND c.COD_ITEM = s.COD_ITEM AND c.CANCELADO = 'N')
 ORDER BY s.COD_ITEM, s.MASCARA, s.COD_DEPOSITO"""

def carregar_env():
    for linha in (RAIZ / ".env").read_text(encoding="utf-8").splitlines():
        linha = linha.strip()
        if linha and not linha.startswith("#") and "=" in linha:
            chave, valor = linha.split("=", 1)
            os.environ.setdefault(chave.strip(), valor.strip())

def conectar(usuario, senha):
    """Conecta com os dados do .env e recusa qualquer banco que não seja a homologação."""
    import oracledb
    E = os.environ
    if E.get("ORACLE_LIB_DIR"):
        try:
            oracledb.init_oracle_client(lib_dir=E["ORACLE_LIB_DIR"], config_dir=E.get("ORACLE_CONFIG_DIR") or None)
        except oracledb.ProgrammingError:
            pass  # já inicializado
    porta = int(E.get("DB_PORT") or 1521)
    dsn = (oracledb.makedsn(E["DB_HOST"], porta, sid=E["DB_SID"]) if E.get("DB_SID")
           else oracledb.makedsn(E["DB_HOST"], porta, service_name=E["DB_SERVICE_NAME"]))
    conn = oracledb.connect(user=usuario, password=senha, dsn=dsn)
    cur = conn.cursor()
    cur.execute("SELECT SYS_CONTEXT('USERENV', 'DB_NAME') FROM DUAL")
    banco = (cur.fetchone()[0] or "").upper()
    if banco not in BANCOS_PERMITIDOS:
        conn.close()
        sys.exit(f"PARADO: o .env aponta para o banco {banco}. Este script só roda em {' ou '.join(BANCOS_PERMITIDOS)}.")
    return conn

class Plano:
    def __init__(self):
        self.lancamentos, self.casos = [], []

    def contar(self, nr, item, qtd, corredor="A01", quem=None, **extra):
        dep, cod, masc = item
        lanc = {"idLocal": MARCA + str(uuid.uuid4())[9:], "codEmpresa": EMPRESA, "codDeposito": dep,
                "corredor": corredor, "codItem": cod, "mascara": masc, "qtd": round(qtd, 3), "nrContagem": nr,
                "contador": quem or QUEM[nr], "dispositivo": "SIMULADOR",
                "dtRegistro": datetime.now().isoformat(timespec="seconds"), **extra}
        self.lancamentos.append(lanc)
        return lanc

    def par(self, item, q1, q2=None, corredor="A01"):
        self.contar(1, item, q1, corredor)
        self.contar(2, item, q1 if q2 is None else q2, corredor)

    def caso(self, titulo, item, saldo, esperado):
        dep, cod, masc = item
        self.casos.append((titulo, dep, cod, "" if masc == "-" else masc, saldo, esperado))

def montar(candidatos, reserva, usados=None, plano=None):
    """candidatos: [(dep, cod, masc, saldo)]; reserva: {(cod, masc): saldo no almox 900}.
    usados/plano: passe os mesmos em várias chamadas para acumular rodadas sem repetir item."""
    por_item = {}
    for dep, cod, masc, sld in candidatos:
        por_item.setdefault((cod, masc), []).append((str(dep), float(sld)))
    usados = set() if usados is None else usados

    def pegar(qtd, filtro=lambda k, deps: True):
        achados = []
        # um item a cada 5 é com máscara, para o teste cobrir os configuráveis
        chaves = sorted(por_item, key=lambda k: (k[1] == "-", k))
        mascarados, simples = [k for k in chaves if k[1] != "-"], [k for k in chaves if k[1] == "-"]
        ordem = (mascarados[:1] + simples) if len(usados) % 5 == 0 else simples + mascarados
        for k in ordem + chaves:
            if len(achados) == qtd:
                break
            if k not in usados and filtro(k, por_item[k]):
                usados.add(k)
                dep, sld = por_item[k][0]
                achados.append(((dep, k[0], k[1]), sld, k))
        if len(achados) < qtd:
            print(f"aviso: só achei {len(achados)} de {qtd} itens para um dos casos")
        return achados

    p = plano or Plano()
    sem_reserva = lambda k, deps: len(deps) == 1 and not reserva.get(k)
    com_reserva = lambda k, deps: len(deps) == 1 and reserva.get(k, 0) >= 1

    # transferência entre depósitos primeiro: é o filtro mais raro
    for item, sld, k in pegar(2, lambda k, deps: len(deps) >= 2):
        (dep_a, sld_a), (dep_b, sld_b) = por_item[k][:2]
        a, b = (dep_a, k[0], k[1]), (dep_b, k[0], k[1])
        p.par(a, sld_a - 2)
        p.par(b, sld_b + 2, corredor="B01")
        p.caso("Falta num depósito e sobra em outro", a, sld_a, f"transferir 2: {dep_a} -> {dep_b}")
    for item, sld, k in pegar(4):
        p.par(item, sld)
        p.caso("Contagem certa", item, sld, "nada a fazer")
    for item, sld, k in pegar(2, sem_reserva):
        p.par(item, sld + 3)
        p.caso("Contado a mais, sem reserva", item, sld, "acerto para mais de 3")
    for item, sld, k in pegar(1, com_reserva):
        q = min(1, reserva[k])
        p.par(item, sld + q)
        p.caso("Contado a mais, reserva cobre", item, sld, f"puxar {q:g} do {RESERVA}")
    for item, sld, k in pegar(1, com_reserva):
        p.par(item, sld + reserva[k] + 2)
        p.caso("Contado a mais, reserva não cobre", item, sld, f"puxar {reserva[k]:g} do {RESERVA} + acerto de 2")
    for item, sld, k in pegar(2, lambda k, deps: len(deps) == 1):
        p.par(item, sld - 3)
        p.caso("Contado a menos", item, sld, f"transferir 3 para o {RESERVA}")
    for item, sld, k in pegar(3):
        p.par(item, sld, sld - 1)
        p.caso("1ª diferente da 2ª", item, sld, "aguarda a 3ª (ajuste bloqueado)")
    for item, sld, k in pegar(2):
        p.par(item, sld, sld - 2)
        p.contar(3, item, sld - 2)
        p.caso("Decidido na 3ª", item, sld, "final = saldo - 2")
    for item, sld, k in pegar(1):
        for nr in (1, 2):
            p.contar(nr, item, 1, "A01")
            p.contar(nr, item, sld - 1, "B02")
        p.caso("Mesmo item em dois corredores", item, sld, "soma bate: certo; mostra A01, B02")
    for item, sld, k in pegar(1):
        p.contar(1, item, sld)
        p.caso("Só a 1ª contagem", item, sld, "aguarda a 3ª")
    for item, sld, k in pegar(1):
        p.contar(1, item, 0)
        p.caso("Zero só na 1ª (conferir!)", item, sld, "a view marca CONFERIDO com uma contagem só")
    for item, sld, k in pegar(1):
        p.par(item, 0)
        p.caso("Zero nas duas", item, sld, f"transferir tudo para o {RESERVA}")
    for item, sld, k in pegar(1):
        errado = p.contar(1, item, sld + 50)
        p.lancamentos.append({**errado, "cancelado": True})
        p.par(item, sld)
        p.caso("Lançamento cancelado e refeito", item, sld, "certo (o errado não conta)")
    for item, sld, k in pegar(1):
        p.contar(1, item, sld)
        p.contar(2, item, sld, quem=QUEM[1])
        p.caso("Mesma pessoa na 1ª e na 2ª", item, sld, "2ª REJEITADA; fica aguardando a 3ª")
    sufixo = uuid.uuid4().hex[:5].upper()  # código único por rodada/execução
    for n, qtd in ((1, 5), (2, 12)):
        item = ("1", f"SIM-NAOCAD-{sufixo}-{n}", "-")
        p.contar(1, item, qtd, "C01", naoCadastrado=True, descDigitada=f"Peça sem etiqueta {n} (simulação)")
        p.caso("Não cadastrado", item, 0, "aba Não cadastrados")
    return p

def gravar(lancamentos):
    """Grava em MAZI_CONSUMO.INV_CONTAGEM com as mesmas validações do celular (processar_lancamento).
    Tudo numa transação: se der erro no meio, nada fica gravado."""
    import inventario_rotas as inv
    leitura = conectar(os.environ["DB_USER"], os.environ["DB_PASS"])  # o MAZI_CONSUMO não lê os almoxarifados
    cur = leitura.cursor()
    cur.execute("SELECT COD_ALMOX, DESCRICAO FROM FOCCO3I.TALMOXARIFADOS WHERE EMPR_ID = :emp", {"emp": EMPRESA})
    depositos = {EMPRESA: {str(c).strip(): d for c, d in cur.fetchall() if inv.deposito_ativo(d)}}
    leitura.close()

    conn = conectar(os.environ["DB_CONSUMO_USER"], os.environ["DB_CONSUMO_PASSWORD"])
    try:
        cur = conn.cursor()
        resultados = []
        for dados in lancamentos:
            status, motivo = inv.processar_lancamento(cur, inv.Lancamento(**dados), depositos)
            resultados.append({"status": status, "motivo": motivo or ""})
        conn.commit()
    finally:
        conn.close()  # sem commit, o Oracle desfaz
    return resultados

def limpar():
    conn = conectar(os.environ["DB_CONSUMO_USER"], os.environ["DB_CONSUMO_PASSWORD"])
    cur = conn.cursor()
    filtro = {"m": MARCA + "%"}
    cur.execute("""DELETE FROM MAZI_CONSUMO.INV_ACEITE
                    WHERE (COD_EMPRESA, COD_DEPOSITO, COD_ITEM, MASCARA) IN
                          (SELECT COD_EMPRESA, COD_DEPOSITO, COD_ITEM, MASCARA
                             FROM MAZI_CONSUMO.INV_CONTAGEM WHERE ID_LOCAL LIKE :m)""", filtro)
    aceites = cur.rowcount
    cur.execute("DELETE FROM MAZI_CONSUMO.INV_CONTAGEM WHERE ID_LOCAL LIKE :m", filtro)
    contagens = cur.rowcount
    conn.commit()
    conn.close()
    print(f"Apagados: {contagens} contagens e {aceites} aceites da simulação.")

def main():
    carregar_env()
    if "--limpar" in sys.argv:
        return limpar()
    sys.path.insert(0, str(RAIZ / "Inventario"))
    from inventario_ajustes import SQL_SALDO_RESERVA

    conn = conectar(os.environ["DB_USER"], os.environ["DB_PASS"])
    cur = conn.cursor()
    rodadas = 1
    if "--rodadas" in sys.argv:
        rodadas = max(1, int(sys.argv[sys.argv.index("--rodadas") + 1]))
    # itens que já têm contagem (de execuções anteriores) ficam de fora no próprio SQL_CANDIDATOS
    cur.execute(SQL_CANDIDATOS, {"emp": EMPRESA})
    candidatos = cur.fetchall()
    cur.execute(SQL_SALDO_RESERVA, {"emp": EMPRESA, "res": RESERVA})
    reserva = {(c, m): float(s) for c, m, s in cur.fetchall()}
    conn.close()
    if not candidatos:
        sys.exit("Sem itens: gere a base e congele o saldo da empresa 1 antes.")

    usados, plano = set(), Plano()
    for _ in range(rodadas):
        montar(candidatos, reserva, usados, plano)
    resultados = gravar(plano.lancamentos)

    print(f"\n{'SITUAÇÃO':36} {'DEP':>4}  {'CÓDIGO':16} {'MÁSCARA':14} {'SALDO':>9}  ESPERADO")
    for titulo, dep, cod, masc, sld, esperado in plano.casos:
        print(f"{titulo:36} {dep:>4}  {cod:16} {masc[:14]:14} {sld:>9g}  {esperado}")
    resumo = {}
    for r in resultados:
        resumo[r["status"]] = resumo.get(r["status"], 0) + 1
    print(f"\n{len(resultados)} lançamentos processados: {resumo}")
    for r in resultados:
        if r["status"] in ("rejeitado", "erro"):
            print("  " + r["status"] + ": " + r["motivo"])

if __name__ == "__main__":
    main()
