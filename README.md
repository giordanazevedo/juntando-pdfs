# Juntando PDFs

Aplicação web para juntar arquivos PDF ou transformar fotos em um PDF, processando os arquivos localmente no navegador.

## Executar localmente

```bash
npm install
npm run dev
```

## Gerar a versão de produção

```bash
npm run build
```

O conteúdo pronto para publicação é criado na pasta `dist/`.

## Publicar no Firebase Hosting

O projeto Firebase `juntandopdfs` já está configurado como destino padrão:

```bash
firebase deploy --only hosting
```

## Formatos aceitos

- Junção: arquivos PDF.
- Conversão: imagens JPG, PNG e WEBP.

Os arquivos não são enviados para o Firebase; a conversão e a junção acontecem no dispositivo do usuário.
