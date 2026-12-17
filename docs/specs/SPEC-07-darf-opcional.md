# SPEC 07 · Avaliar emissão futura de DARF

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Situação: adiada** por decisão do usuário em 17/12/2026 (sem emissão e sem tela de histórico de DARF; os números de DARF de pagamentos e recolhimentos continuam nos relatórios). Contrato revisto na [02G](SPEC-02G-contratos-11-12.md).

**Entrega.** Decisão separada sobre geração de guias RAD/PCONT.

**Entrada.** [06B · Homologar, restaurar e liberar a operação](SPEC-06B-homologacao.md).

**Rastreabilidade.** RF-17. Cenários associados: AT-18. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** contracts/rfb-endpoints.json, docs/specs/referencias/api-rfb/00-indice.md.

## Implementação

1. Conferir rotas e ambiguidades do contrato aplicável e definir poderes de solicitante/aprovador.
2. Simular prévia, autorização, confirmação e vínculo de recibo à intenção. Tratar timeout como desfecho incerto.
3. Manter geração desabilitada até decisão funcional e técnica expressa. A conclusão da conciliação depende apenas das etapas até 06B.

## Contrato desta entrega

As operações federais de geração são POST /rad/{cnpj} e POST /pcont/{cnpj} (Produção Restrita em `/prr-apuracao-cbs/v2`). Desde 07/12/2026 são **assíncronas**: seguem o guia comum (tíquete, situação, link e download do arquivo de retorno) e ficam fora da cota de 4 aberturas por dia. Verificar situação de negócio, resposta e desfecho da operação antes de orientar o operador. O acesso usado nas consultas não concede automaticamente poder de emissão.

**Divergências registradas no contrato (revistas em 17/12/2026).** (1) O caminho recebe a raiz de 8 dígitos desde a 1.1 ([RAD](referencias/api-rfb/08-darf-rad.md), [PCONT](referencias/api-rfb/09-darf-pcont.md)); um exemplo PCONT ainda traz 14. (2) O exemplo oficial de sucesso usa `informacoesPagamento.dataMaximaPagamento`, enquanto o schema v1.0.0 exige `dataVencimento` e fecha o objeto: o exemplo é rejeitado, e só trocar o nome do campo o torna válido ([schema RAD](referencias/api-rfb/16-schema-darf-rad.md), [schema PCONT](referencias/api-rfb/17-schema-darf-pcont.md)). (3) Os códigos de erro do schema PCONT são os do RAD; os códigos PCONT publicados na situação (`DEBITOS_NAO_ENCONTRADOS`, `PA_SEM_SALDO_DEVEDOR`, `VALOR_PARCIAL_SUPERIOR_TOTAL`, `PCONT_RECUSADO`, `PCONT_EXPIRADO`) não estão nele. (4) A forma de entrega do DARF pronto não foi confirmada. Registrar a variante recebida e não classificar sucesso automaticamente até identificar o contrato efetivo. Timeout ou retorno inconsistente deixa a intenção em verificação manual, sem nova emissão.

## Contrato da Receita (api-rfb)

Fontes: [RAD](referencias/api-rfb/08-darf-rad.md), [PCONT](referencias/api-rfb/09-darf-pcont.md), schemas [16](referencias/api-rfb/16-schema-darf-rad.md) e [17](referencias/api-rfb/17-schema-darf-pcont.md). Operações assíncronas, com Bearer, JSON e CNPJ-base de 8 dígitos no caminho; o resultado é o arquivo de retorno baixado via `urlAssinada`.

| | RAD `POST /rad/{cnpj}` | PCONT `POST /pcont/{cnpj}` |
| --- | --- | --- |
| Corpo | Objeto: `urlRetorno`, `chaveDFE` (lista de 1 a 99), `opcaoPagamento` e `valorDarfParcial` (lista na mesma ordem); soma dos principais ≥ R$ 10,00 | Objeto: `urlRetorno`, `pa` (`MM/AAAA`), `opcaoPagamento` e `valorDarfParcial` |
| Opções | `PAGAMENTO_PARCIAL` exige o valor; em `PAGAMENTO_TOTAL` ele é ignorado | A opção total é exemplificada sem valor |
| Sucesso (arquivo) | `tiqueteSolicitacao`, `cdRetorno=DARF_GERADO`; `darf` e `informacoesPagamento` opcionais no schema (`dataVencimento`, `valorDarfPrincipal`, `valorDarfTotal`) | `tiqueteSolicitacao`, `cdRetorno`, `darf` e `informacoesPagamento` obrigatórios, mais `valorDarfMulta` e `valorDarfJuros` |
| Erro (arquivo) | `tiqueteSolicitacao`, `cdRetorno` (`DFE_NAO_ENCONTRADO`, `VALOR_PARCIAL_SUPERIOR_DFE`, `CNPJ_NAO_ADQUIRENTE`, `DADOS_DE_ENTRADA_INVALIDOS`) e `mensagem`; `dadosInvalidos` obrigatório no último | Os mesmos códigos |

A geração da guia não prova arrecadação. Nada disto está implementado.

## Critérios de aceite

- [ ] Executar todo o fluxo de conciliação e verificar zero chamadas de geração.
- [ ] Em simulador, duplo clique não duplica a intenção e um timeout após envio suspende novas emissões até verificação.

## Passagem para a próxima etapa

Parecer de prosseguir ou adiar, requisitos de homologação e critérios de ativação se a extensão for aprovada.

**Consultar ao implementar.** [Contrato federal, schemas e cobertura](referencias/api-rfb/00-indice.md) · [Testes e gates](referencias/aceite-e-operacao.md)
