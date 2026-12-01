# Gaveta

Seus downloads organizados, sem mover nada.

## Lançar uma atualização

1. Abra `package.json` e aumente o número em `"version"` (ex.: `1.2.2` → `1.2.3`).
2. Abra `src/renderer/novidades.js` e adicione no topo o que mudou nessa versão, no mesmo formato
   das outras. É isso que aparece na tela "O que há de novo" depois que o app atualiza.
3. No GitHub Desktop, escreva um resumo da mudança, clique em **Commit to main** e depois em **Push origin**.
4. Pronto. Em uns 3 minutos o GitHub gera o instalador e publica a versão em **Releases**.
   Dá para acompanhar na aba **Actions** do repositório.

Quem tem a Gaveta instalada vê o aviso "Nova versão disponível" na próxima vez que abrir o app
(ou em até 6 horas, se estiver aberto) e só precisa clicar em **Atualizar**.

Se você enviar mudanças sem mudar a versão, nada é publicado — dá para salvar o trabalho aos poucos
e lançar só quando quiser.

## Instalar pela primeira vez

Baixe na página **Releases** do repositório:

- **Windows:** `Gaveta-Setup-x.y.z.exe`
- **Linux (qualquer distro):** `Gaveta-x.y.z-x86_64.AppImage` — dê permissão de execução e abra. Recebe atualizações pelo app.
- **Linux (Ubuntu, Mint, Pop!_OS…):** `Gaveta-x.y.z-amd64.deb`

Como o app não é assinado, o Windows mostra "O Windows protegeu o computador":
clique em **Mais informações → Executar assim mesmo**.

## Rodar a partir do código

```
npm install
npm start
```
