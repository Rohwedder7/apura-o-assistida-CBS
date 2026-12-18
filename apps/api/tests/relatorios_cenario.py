"""Cenário sintético dos relatórios para os testes de domínio (SPEC 05H/05I). Somente dados sintéticos.

A Receita vem dos arquivos oficiais do cenário pelo parser (`FonteReceitaSintetica`, restrita a testes) e a cobertura
da Receita é INJETADA aqui com as declarações da 05H, para exercitar SO_RECEITA/SO_SAP, que o fluxo real nunca produz
(a ingestão nunca declara COMPLETA). As rotas leem a Receita do banco (`FonteReceitaBanco`).
"""
from cbs.relatorios import Cobertura
from cbs.relatorios_fontes import CenarioSintetico, FonteReceitaSintetica, FonteSapSintetica, montar_relatorio

PA1, PA2 = "2026-08", "2026-09"
ESCOPOS = {"A1": ("00123456", PA1), "A2": ("00123456", PA2), "B1": ("00999999", PA1)}
COMPLETA = {"ENTRADA": Cobertura("COMPLETA", ()), "SAIDA": Cobertura("COMPLETA", ())}
PARCIAL = {natureza: Cobertura("INCOMPLETA", ("COLETA_RECEITA_PARCIAL",)) for natureza in ("ENTRADA", "SAIDA")}
COBERTURA_05H = {("00123456", PA1): COMPLETA, ("00123456", PA2): PARCIAL, ("00999999", PA1): COMPLETA}


def relatorio_cenario(base: str, pa: str, cobertura=None, directory=None):
    """Relatório do cenário com a cobertura da Receita declarada (padrão: a da 05H)."""
    periodo = CenarioSintetico.carregar(directory).periodo(base, pa)
    assert periodo is not None
    receita = FonteReceitaSintetica(directory).carregar(base, pa)
    assert receita is not None
    return montar_relatorio(base, pa, receita, FonteSapSintetica(directory).carregar(base, pa), periodo.corte,
                            cobertura or COBERTURA_05H[(base, pa)])


# ---- banco fake: o cenário como o worker o gravaria (SPEC 05I) ----

class BancoFake:
    """Persistência em memória com as leituras `rfb_snapshot*`/`rfb_scopes`, carregada como o fluxo real faria: cada
    arquivo oficial do cenário passa pelo parser e vira um lote RECEITA_FEDERAL com declaração INDETERMINADA
    SEM_BASELINE. O par sem arquivo (00999999 x CREDITOS) recebe o lote vazio que o simulador serve."""

    def __init__(self, directory=None, vazio: bool = False, ambiente: str = "demo"):
        import hashlib
        import json
        from datetime import UTC, datetime

        from cbs.rfb_oficial import build_official_catalog
        from cbs.rfb_snapshot import Cabeca, Escopos, SnapshotPagina

        self._cabeca, self._escopos, self._pagina = Cabeca, Escopos, SnapshotPagina
        self.corte = datetime(2026, 12, 9, 10, 0, 0, 123456, tzinfo=UTC)
        self.lotes: dict[tuple[str, str], dict] = {}
        self.fatos: dict[tuple[str, str], list[dict]] = {}
        # SPEC 04E: histórico tipado do mesmo arquivo (o `historico` do parser, não os fatos EAV).
        self.historico: dict[tuple[str, str], list[dict]] = {}
        self.sem_historico: set[tuple[str, str]] = set()
        self.chamadas: list[str] = []
        self.cortes_head: list = []  # SPEC 04E · S5: corte pedido ao cabeça (None = relógio do banco)
        self.ambiente = ambiente  # SPEC 06E: os lotes só existem neste ambiente
        self.ambientes_lidos: list[str] = []
        self.falha: Exception | None = None
        # SPEC 05K: vínculos chave -> fornecedores dos recolhimentos (vazio = sem lote) e o corte pedido.
        self.vinculos: dict[str, list[str]] = {}
        self.vinculos_cobertura = {"lotesOficiais": 0, "semHistorico": 0}
        self.cortes_vinculos: list = []
        # SPEC 05L: linhas de caixa por (ambiente, raiz, feed) no formato da persistência ("_conflito" = empate
        # divergente), cobertura do histórico por feed, versões extras por (raiz, feed, chave) e estado dos feeds.
        self.caixa: dict[tuple[str, str, str], list[dict]] = {}
        self.caixa_cobertura: dict[str, dict] = {}
        self.pedidos_caixa: list[dict] = []
        self.versoes: dict[tuple[str, str, str], list[dict]] = {}
        self.versoes_cobertura = {"lotesOficiais": 1, "semHistorico": 0}
        self.cortes_versoes: list = []
        self.feeds_estado: dict | None = None
        if vazio:
            return
        from cbs.relatorios_fontes import fixtures_relatorios_dir

        base_dir = directory or fixtures_relatorios_dir()
        catalogo = build_official_catalog()
        capturado = datetime(2026, 10, 6, 8, 0, tzinfo=UTC)
        for numero, (base, feed) in enumerate(
                [(b, f) for b in ("00123456", "00999999") for f in ("DEBITOS", "CREDITOS")], start=1):
            path = base_dir / base / f"rfb-{feed.lower()}.json"
            if path.exists():
                data = path.read_bytes()
                lote = catalogo.parse(feed, data, json.loads(data)["tiqueteSolicitacao"], base)
                sha, gerado, schema, facts = lote.sha256, lote.generated_at, lote.schema_version, lote.facts
                self.historico[(base, feed)] = list(lote.historico["registros"]) if lote.historico else []
            else:
                self.historico[(base, feed)] = []
                sha, gerado, schema, facts = hashlib.sha256(f"vazio|{base}|{feed}".encode()).hexdigest(), \
                    capturado, catalogo.schema_version(feed), ()
            lote_id = f"00000000-0000-4000-8000-{numero:012d}"
            self.lotes[(base, feed)] = {
                "loteId": lote_id, "sha256": sha, "versao": 1, "schemaVersion": schema, "capturedAt": capturado,
                "generatedAt": gerado, "procedencia": "RECEITA_FEDERAL",
                "cobertura": {"seq": 1, "state": "INDETERMINADA", "reasons": ["SEM_BASELINE"], "validFrom": capturado},
            }
            self.fatos[(base, feed)] = [{
                "id": f"00000000-0000-4000-9{numero:03d}-{indice:012d}", "feed": feed, "pa": f.pa, "metric": f.metric,
                "amount": f"{f.amount:.2f}", "valueSource": f.value_source, "itemKey": f.item_key, "origem": f.origem,
                "documento": f.documento, "documentKey": f.document_key, "ordinal": f.ordinal,
                "sourcePointer": f.source_pointer, "versionSeq": 1, "originAt": f.origin_at,
                "originSource": f.origin_source, "knownAt": capturado, "emissao": f.attributes.get("emissao"),
                "registro": f.attributes.get("registro"), "loteId": lote_id, "loteSha256": sha, "loteVersao": 1,
                "schemaVersion": schema, "loteCapturedAt": capturado, "loteGeneratedAt": gerado,
                "procedencia": "RECEITA_FEDERAL", "conflitoVersao": False,
            } for indice, f in enumerate(sorted(facts, key=lambda x: (x.item_key, x.metric)), start=1)]

    def _falhar(self):
        if self.falha is not None:
            raise self.falha

    async def rfb_snapshot_head(self, environment, base_cnpj, pa, cutoff=None):
        self.chamadas.append("head")
        self.cortes_head.append(cutoff)
        self._falhar()
        self.ambientes_lidos.append(environment)
        feeds = {}
        if environment != self.ambiente:
            return self._cabeca.model_validate({"corteConhecimento": self.corte, "feeds": feeds})
        for (base, feed), lote in self.lotes.items():
            if base == base_cnpj:
                feeds[feed] = {**lote, "temFatosNoPa": any(f["pa"] == pa for f in self.fatos[(base, feed)])}
        return self._cabeca.model_validate({"corteConhecimento": self.corte, "feeds": feeds})

    async def rfb_snapshot(self, environment, base_cnpj, pa, feed, after=None, limit=1000, cutoff=None):
        self.chamadas.append("snapshot")
        self._falhar()
        assert cutoff == self.corte and environment == self.ambiente
        linhas = [f for f in self.fatos.get((base_cnpj, feed), []) if f["pa"] == pa]
        inicio = 0 if after is None else next(i for i, f in enumerate(linhas) if f["id"] == after) + 1
        pagina = linhas[inicio:inicio + limit]
        proximo = pagina[-1]["id"] if inicio + limit < len(linhas) else None
        return self._pagina.model_validate({"facts": pagina, "nextAfter": proximo})

    # ---- SPEC 04E · S1/S2: agregação e lista tipadas no MESMO corte do cabeça ----

    def _registros_tipados(self, base_cnpj, pa, feed):
        from cbs.batches import utc_text

        lote = self.lotes[(base_cnpj, feed)]
        linhas = []
        for r in self.historico.get((base_cnpj, feed), []):
            if r["pa"] != pa:
                continue
            linhas.append({
                "itemKey": f"of1:{r['origem']}:{r['documento']}:{r['chave']}", "pa": r["pa"], "origem": r["origem"],
                "documento": r["documento"], "chave": r["chave"], "emissao": r["emissao"], "registro": r["registro"],
                "atualizacao": r["atualizacao"], "knownAt": utc_text(lote["capturedAt"]),
                "sourcePointer": r["sourcePointer"], "loteId": lote["loteId"], "loteSha256": lote["sha256"],
                "loteVersao": 1, "loteCapturedAt": utc_text(lote["capturedAt"]), "escritaPor": "INGESTAO",
                "valores": {k: None if v is None else f"{v:.2f}" for k, v in r["valores"].items()},
                "conflitoVersao": False, "documentoEmConflito": False,
            })
        return sorted(linhas, key=lambda linha: linha["itemKey"])

    async def rfb_history_aggregate(self, environment, base_cnpj, pa, feed, medidas, cutoff=None, dimensao=None,
                                    filtros=None):
        from decimal import Decimal

        from cbs.rfb_historico_leitura import Agregacao
        from cbs.rfb_oficial import HISTORICO_COLUNA

        self.chamadas.append("aggregate")
        self._falhar()
        assert cutoff == self.corte and environment == self.ambiente
        linhas = self._registros_tipados(base_cnpj, pa, feed)
        pendente = (base_cnpj, feed) in self.sem_historico and bool(linhas)
        total, informados, sem_valor = {}, {}, {}
        for medida in medidas:
            valores = [Decimal(v) for linha in linhas if (v := linha["valores"][HISTORICO_COLUNA[medida]]) is not None]
            total[medida] = f"{sum(valores, Decimal('0.00')):.2f}" if valores else None
            informados[medida], sem_valor[medida] = len(valores), len(linhas) - len(valores)
        lote = self.lotes[(base_cnpj, feed)]
        return Agregacao.model_validate({
            "corte": self.corte, "total": total, "informados": informados, "semValor": sem_valor,
            "registros": 0 if pendente else len(linhas), "documentos": len({linha["chave"] for linha in linhas}),
            "conflitos": {"registros": 0, "documentos": 0},
            "lotes": [] if not linhas or pendente else [{"loteId": lote["loteId"], "versao": 1,
                                                         "escritaPor": "INGESTAO", "registros": len(linhas)}],
            "cobertura": {"lotesOficiais": 1 if linhas else 0, "semHistorico": 1 if pendente else 0,
                          "loteIdsSemHistorico": [lote["loteId"]] if pendente else []},
        })

    async def rfb_history_rows(self, environment, base_cnpj, pa, feed, conflito="MARCAR", cutoff=None, cursor=None,
                               limit=1000, ordenar=None, direcao=None, filtros=None):
        from cbs.rfb_historico_leitura import PaginaTipada

        self.chamadas.append("rows")
        self._falhar()
        assert cutoff == self.corte and environment == self.ambiente and conflito == "MARCAR"
        assert ordenar in (None, "chave") and direcao in (None, "asc", "desc")
        linhas = self._registros_tipados(base_cnpj, pa, feed)
        if ordenar == "chave":
            # SPEC 04E · S6: chave em ordem de bytes (COLLATE "C" na persistência), desempate por itemKey crescente.
            linhas.sort(key=lambda linha: linha["itemKey"])
            linhas.sort(key=lambda linha: linha["chave"], reverse=direcao == "desc")
        inicio = 0 if cursor is None else int(cursor[1:])
        pagina = linhas[inicio:inicio + limit]
        proximo = f"c{inicio + limit}" if inicio + limit < len(linhas) else None
        return PaginaTipada.model_validate({"corte": self.corte, "registros": pagina, "nextCursor": proximo})

    async def rfb_scopes(self, environment):
        self.chamadas.append("scopes")
        self._falhar()
        self.ambientes_lidos.append(environment)
        if environment != self.ambiente:
            return self._escopos.model_validate({"scopes": [], "truncated": False})
        pares = sorted({(base, f["pa"]) for (base, _feed), fatos in self.fatos.items() for f in fatos})
        escopos: dict[str, list[str]] = {}
        for base, pa in pares:
            escopos.setdefault(base, []).append(pa)
        return self._escopos.model_validate({"scopes": [{"baseCnpj": b, "pas": p} for b, p in escopos.items()],
                                             "truncated": False})

    async def rfb_supplier_links(self, environment, base_cnpj, cutoff=None, cursor=None, limit=1000):
        from cbs.rfb_historico_leitura import PaginaVinculos

        self.chamadas.append("links")
        self.cortes_vinculos.append(cutoff)
        self._falhar()
        assert environment == self.ambiente or not self.vinculos
        chaves = sorted(self.vinculos, key=lambda chave: chave.encode())
        inicio = 0 if cursor is None else int(cursor[1:])
        pagina = chaves[inicio:inicio + limit]
        proximo = f"v{inicio + limit}" if inicio + limit < len(chaves) else None
        return PaginaVinculos.model_validate({
            "corte": cutoff or self.corte, "nextCursor": proximo, "cobertura": self.vinculos_cobertura,
            "links": [{"chave": chave, "fornecedores": sorted(self.vinculos[chave])} for chave in pagina],
        })

    # ---- SPEC 05L · caixa, versões e estado dos feeds (a vigência real está em rfbCaixa.db.test.mjs) ----

    async def rfb_darf_lines(self, environment, base_cnpj, feed, base, de, ate, *, tipo=None, numero_darf=None,
                             chave=None, ordenar=None, direcao=None, pagina=1, tamanho=25, cutoff=None):
        from decimal import Decimal

        from cbs.rfb_historico_leitura import PaginaCaixa

        self.chamadas.append("darf-lines")
        self._falhar()
        self.pedidos_caixa.append({"environment": environment, "feed": feed, "base": base, "de": de, "ate": ate,
                                   "tipo": tipo, "numeroDarf": numero_darf, "ordenar": ordenar, "pagina": pagina})
        linhas = [linha for linha in self.caixa.get((environment, base_cnpj, feed), [])
                  if (base != "pa" or de <= linha["pa"] <= ate) and (tipo is None or linha["tipo"] == tipo)
                  and (numero_darf is None or linha["numeroDarf"] == numero_darf)]
        linhas.sort(key=lambda linha: (linha["numeroDarf"], linha["sequencial"]))
        validas = [{k: v for k, v in linha.items() if k != "_conflito"} for linha in linhas if not linha.get("_conflito")]
        soma = {campo: sum((Decimal(linha[campo]) for linha in validas), Decimal("0.00"))
                for campo in ("principal", "multa", "juros", "total")}
        nao_fecham = sum(1 for linha in validas if Decimal(linha["principal"]) + Decimal(linha["multa"])
                         + Decimal(linha["juros"]) != Decimal(linha["total"]))
        inicio = (pagina - 1) * tamanho
        return PaginaCaixa.model_validate({
            "corte": cutoff or self.corte, "total": len(validas), "pagina": pagina, "tamanho": tamanho,
            "totais": {campo: f"{valor:.2f}" for campo, valor in soma.items()} if validas else None,
            "naoFecham": nao_fecham, "conflitos": len(linhas) - len(validas),
            "cobertura": self.caixa_cobertura.get(feed, {"lotesOficiais": 1 if linhas else 0, "semHistorico": 0}),
            "linhas": validas[inicio:inicio + tamanho],
        })

    async def rfb_history_versions(self, environment, base_cnpj, feed, pa, chave, cutoff=None, cursor=None, limit=200):
        from cbs.rfb_historico_leitura import PaginaVersoes

        self.chamadas.append("versions")
        self.cortes_versoes.append(cutoff)
        self._falhar()
        extra = self.versoes.get((base_cnpj, feed, chave))
        if extra is None:
            extra = [] if environment != self.ambiente else [{
                "itemKey": linha["itemKey"], "origem": linha["origem"], "documento": linha["documento"],
                "atualizacao": linha["atualizacao"], "knownAt": linha["knownAt"], "loteId": linha["loteId"],
                "loteVersao": 1, "escritaPor": "INGESTAO", "vigente": True, "conflito": False,
                "valores": linha["valores"]} for linha in self._registros_tipados(base_cnpj, pa, feed)
                if linha["chave"] == chave]
        inicio = 0 if cursor is None else int(cursor[1:])
        pagina = extra[inicio:inicio + limit]
        proximo = f"p{inicio + limit}" if inicio + limit < len(extra) else None
        return PaginaVersoes.model_validate({"corte": cutoff or self.corte, "cobertura": self.versoes_cobertura,
                                             "versoes": pagina, "nextCursor": proximo})

    async def rfb_feed_status(self, environment, base_cnpj):
        from cbs.rfb_historico_leitura import EstadoFeeds

        self.chamadas.append("feeds")
        self._falhar()
        if self.feeds_estado is not None:
            return EstadoFeeds.model_validate(self.feeds_estado)
        feeds = []
        for feed in ("DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"):
            lote = self.lotes.get((base_cnpj, feed)) if environment == self.ambiente else None
            feeds.append({
                "feed": feed, "cobertura": None if lote is None else {"state": "INDETERMINADA", "reasons": ["SEM_BASELINE"]},
                "consulta": None if lote is None else {"state": "DONE", "updatedAt": lote["capturedAt"], "errorCode": None},
                "ingestao": None if lote is None else {"version": 1, "generatedAt": lote["generatedAt"],
                                                       "capturedAt": lote["capturedAt"], "recordCount": 1},
                "lotes": 0 if lote is None else 1, "semHistorico": 0, "desvios": 0})
        return EstadoFeeds.model_validate({"feeds": feeds})
