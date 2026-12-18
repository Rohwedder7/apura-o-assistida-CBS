"""Configuração comum dos testes da API. Somente dados sintéticos.

SPEC 06A (ADR 020 D9): o cliente de teste usa Host fora do loopback (`test`), o que ligaria o cookie `Secure` e o
cliente HTTP deixaria de reenviá-lo. Os testes desligam explicitamente (CBS_COOKIE_SECURE=0); os testes do cookie
sobrescrevem com monkeypatch.
"""
import os

os.environ.setdefault("CBS_COOKIE_SECURE", "0")
