# SPEC 07 · Avaliar emissão futura de DARF

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Decisão separada sobre geração de guias RAD/PCONT.

**Entrada.** [06B · Homologar, restaurar e liberar a operação](SPEC-06B-homologacao.md).

**Rastreabilidade.** RF-17. Cenários associados: AT-18. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** contracts/rfb-endpoints.json, docs/specs/referencias/api-rfb/00-indice.md.

## Implementação

1. Conferir rotas e ambiguidades do contrato aplicável e definir poderes de solicitante/aprovador.
2. Simular prévia, autorização, confirmação e vínculo de recibo à intenção. Tratar timeout como desfecho incerto.
3. Manter geração desabilitada até decisão funcional e técnica expressa. A conclusão da conciliação depende apenas das etapas até 06B.

## Contrato desta entrega

As operações federais de geração são POST /rad/{cnpj} e POST /pcont/{cnpj}. Verificar situação de negócio, resposta e desfecho da operação antes de orientar o operador. O acesso usado nas consultas não concede automaticamente poder de emissão.

**Divergências registradas no contrato (06/12/2026).** (1) O caminho exige CNPJ de 14 dígitos ([RAD](referencias/api-rfb/08-darf-rad.md), [PCONT](referencias/api-rfb/09-darf-pcont.md)), mas um exemplo de URL traz apenas oito. (2) O exemplo oficial de sucesso usa `informacoesPagamento.dataMaximaPagamento`, enquanto o schema v1.0.0 exige `dataVencimento` e fecha o objeto: o exemplo é rejeitado, e só trocar o nome do campo o torna válido ([schema RAD](referencias/api-rfb/16-schema-darf-rad.md), [schema PCONT](referencias/api-rfb/17-schema-darf-pcont.md)). (3) A página PCONT cita códigos de erro de DF-e e adquirente. Registrar a variante recebida e não classificar sucesso automaticamente até identificar o contrato efetivo. Timeout ou retorno inconsistente deixa a intenção em verificação manual, sem nova emissão.

## Contrato da Receita (api-rfb)

Fontes: [RAD](referencias/api-rfb/08-darf-rad.md), [PCONT](referencias/api-rfb/09-darf-pcont.md), schemas [16](referencias/api-rfb/16-schema-darf-rad.md) e [17](referencias/api-rfb/17-schema-darf-pcont.md). Operações síncronas, com Bearer, JSON e CNPJ de 14 dígitos no caminho.

| | RAD `POST /rad/{cnpj}` | PCONT `POST /pcont/{cnpj}` |
| --- | --- | --- |
| Corpo | Lista, uma entrada por DF-e: `chaveDFE`, `opcaoPagamento` e `valorDarfParcial` | Objeto: `pa` (`MM/AAAA`), `opcaoPagamento` e `valorDarfParcial` |
| Opções | `PAGAMENTO_PARCIAL` exige o valor; em `PAGAMENTO_TOTAL` ele é ignorado | A opção total é exemplificada sem valor |
| Sucesso | `cdRetorno=DARF_GERADO`; `darf.chavePIX`, `codigoBarras`, `linkDarfPDF`; `informacoesPagamento.dataVencimento`, `valorDarfPrincipal`, `valorDarfTotal` | O mesmo, mais `valorDarfMulta` e `valorDarfJuros` |
| Erro | `cdRetorno` (`DFE_NAO_ENCONTRADO`, `VALOR_PARCIAL_SUPERIOR_DFE`, `CNPJ_NAO_ADQUIRENTE`, `DADOS_DE_ENTRADA_INVALIDOS`) e `mensagem`; `dadosInvalidos` obrigatório no último | Os mesmos códigos |

A geração da guia não prova arrecadação. Nada disto está implementado.

## Critérios de aceite

- [ ] Executar todo o fluxo de conciliação e verificar zero chamadas de geração.
- [ ] Em simulador, duplo clique não duplica a intenção e um timeout após envio suspende novas emissões até verificação.

## Passagem para a próxima etapa

Parecer de prosseguir ou adiar, requisitos de homologação e critérios de ativação se a extensão for aprovada.

**Consultar ao implementar.** [Contrato federal, schemas e cobertura](referencias/api-rfb/00-indice.md) · [Testes e gates](referencias/aceite-e-operacao.md)
