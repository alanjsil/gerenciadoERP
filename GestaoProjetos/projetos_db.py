"""Banco SQLite do sistema de projetos (independente do ERP). Esquema versionado por PRAGMA user_version."""
import sqlite3
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

_SCHEMA_V1 = """
CREATE TABLE usuarios (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  login TEXT NOT NULL UNIQUE COLLATE NOCASE,
  senha_hash TEXT NOT NULL,
  papel TEXT NOT NULL DEFAULT 'usuario' CHECK (papel IN ('admin','usuario')),
  ativo INTEGER NOT NULL DEFAULT 1,
  trocar_senha INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL,
  ultimo_acesso TEXT
);
CREATE TABLE sessoes (
  token_hash TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em TEXT NOT NULL,
  expira_em TEXT NOT NULL,
  ip TEXT
);
CREATE TABLE projetos (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  descricao TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planejado' CHECK (status IN ('planejado','andamento','pausado','concluido')),
  inicio TEXT NOT NULL,
  fim TEXT NOT NULL,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  excluido_em TEXT
);
CREATE TABLE membros (
  projeto_id INTEGER NOT NULL REFERENCES projetos(id) ON DELETE CASCADE,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  permissao TEXT NOT NULL CHECK (permissao IN ('gestor','editor','leitor')),
  funcao TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (projeto_id, usuario_id)
);
CREATE TABLE etapas (
  id INTEGER PRIMARY KEY,
  projeto_id INTEGER NOT NULL REFERENCES projetos(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  inicio TEXT NOT NULL,
  fim TEXT NOT NULL,
  progresso INTEGER NOT NULL DEFAULT 0 CHECK (progresso BETWEEN 0 AND 100),
  resp_id INTEGER REFERENCES usuarios(id),
  rev INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE acoes (
  id INTEGER PRIMARY KEY,
  projeto_id INTEGER NOT NULL REFERENCES projetos(id) ON DELETE CASCADE,
  oque TEXT NOT NULL,
  porque TEXT NOT NULL DEFAULT '',
  resp_id INTEGER REFERENCES usuarios(id),
  prazo TEXT NOT NULL,
  esforco REAL NOT NULL DEFAULT 0 CHECK (esforco >= 0),
  status TEXT NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta','andamento','concluida')),
  criado_em TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE auditoria (
  id INTEGER PRIMARY KEY,
  em TEXT NOT NULL,
  usuario_id INTEGER,
  projeto_id INTEGER,
  entidade TEXT NOT NULL,
  entidade_id INTEGER,
  acao TEXT NOT NULL,
  detalhe TEXT NOT NULL DEFAULT ''
);
CREATE TABLE config (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);
CREATE INDEX ix_membros_usuario ON membros(usuario_id);
CREATE INDEX ix_etapas_projeto ON etapas(projeto_id);
CREATE INDEX ix_acoes_projeto ON acoes(projeto_id);
CREATE INDEX ix_sessoes_expira ON sessoes(expira_em);
CREATE INDEX ix_auditoria_projeto ON auditoria(projeto_id, id);
"""

_MIGRACOES = [_SCHEMA_V1]  # a posição + 1 é o user_version; para evoluir, acrescente um script novo no fim

def agora() -> str:
    return datetime.now().isoformat(timespec="seconds")

class Banco:
    def __init__(self, caminho):
        self.caminho = Path(caminho)
        self.caminho.parent.mkdir(parents=True, exist_ok=True)
        self._migrar()

    def _abrir(self) -> sqlite3.Connection:
        c = sqlite3.connect(str(self.caminho), timeout=15, isolation_level=None)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys = ON")
        return c

    def _migrar(self) -> None:
        c = self._abrir()
        try:
            c.execute("PRAGMA journal_mode = WAL")
            ver = c.execute("PRAGMA user_version").fetchone()[0]
            for i in range(ver, len(_MIGRACOES)):
                c.execute("BEGIN IMMEDIATE")
                try:
                    for cmd in [x for x in _MIGRACOES[i].split(";") if x.strip()]:
                        c.execute(cmd)
                    c.execute(f"PRAGMA user_version = {i + 1}")
                    c.execute("COMMIT")
                except Exception:
                    c.execute("ROLLBACK")
                    raise
        finally:
            c.close()

    @contextmanager
    def leitura(self):
        c = self._abrir()
        try:
            yield c
        finally:
            c.close()

    @contextmanager
    def escrita(self):
        """Transação com BEGIN IMMEDIATE: grava tudo ou nada; uma escrita por vez."""
        c = self._abrir()
        try:
            c.execute("BEGIN IMMEDIATE")
            try:
                yield c
                c.execute("COMMIT")
            except BaseException:
                c.execute("ROLLBACK")
                raise
        finally:
            c.close()
