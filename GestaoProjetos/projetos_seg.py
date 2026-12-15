"""Segurança do sistema de projetos: senha (scrypt), token de sessão e limite de tentativas de login.
Só biblioteca padrão; não importa main nem oracle_server."""
import hashlib
import hmac
import os
import secrets
import threading
import time

_N, _R, _P = 2 ** 14, 8, 1


def hash_senha(senha: str) -> str:
    salt = os.urandom(16)
    h = hashlib.scrypt(senha.encode("utf-8"), salt=salt, n=_N, r=_R, p=_P, dklen=32)
    return f"scrypt${_N}${_R}${_P}${salt.hex()}${h.hex()}"


def confere_senha(senha: str, guardado: str) -> bool:
    try:
        alg, n, r, p, salt, h = guardado.split("$")
        if alg != "scrypt":
            return False
        calc = hashlib.scrypt(senha.encode("utf-8"), salt=bytes.fromhex(salt), n=int(n), r=int(r), p=int(p), dklen=32)
        return hmac.compare_digest(calc.hex(), h)
    except Exception:
        return False


def validar_senha(senha: str, minimo: int = 8) -> str | None:
    """Devolve a mensagem de erro, ou None se a senha serve."""
    if len(senha or "") < minimo:
        return f"A senha precisa ter pelo menos {minimo} caracteres."
    if senha.strip() != senha or senha.isdigit():
        return "Use uma senha sem espaços nas pontas e que não seja só números."
    return None


def novo_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class LimiteTentativas:
    """Trava por chave (e-mail+IP): `maximo` falhas em `janela_s` segundos bloqueiam novas tentativas."""

    def __init__(self, maximo: int = 5, janela_s: int = 300):
        self.maximo, self.janela_s = maximo, janela_s
        self._falhas: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def _limpa(self, chave: str) -> list[float]:
        corte = time.time() - self.janela_s
        lista = [t for t in self._falhas.get(chave, []) if t > corte]
        if lista:
            self._falhas[chave] = lista
        else:
            self._falhas.pop(chave, None)
        return lista

    def bloqueado(self, chave: str) -> bool:
        with self._lock:
            return len(self._limpa(chave)) >= self.maximo

    def falhou(self, chave: str) -> None:
        with self._lock:
            self._limpa(chave)
            self._falhas.setdefault(chave, []).append(time.time())

    def zerar(self, chave: str) -> None:
        with self._lock:
            self._falhas.pop(chave, None)
