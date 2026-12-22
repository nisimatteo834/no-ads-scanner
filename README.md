# Scanner senza pubblicità

App web installabile (PWA) per scansionare documenti dal telefono, migliorare l'immagine e creare PDF da condividere.
Niente pubblicità, niente account, nessun dato inviato a server: tutto viene elaborato sul telefono.

## Funzioni

- **Scansiona** con la fotocamera oppure importa dalla **galleria** (anche più foto insieme, ritagliandole una per una o tutte in automatico)
- **Ritaglio automatico** del foglio, con angoli regolabili a mano (lente d'ingrandimento mentre trascini)
- **Correzione prospettiva**: il foglio fotografato storto diventa un rettangolo dritto
- **Filtri**: Migliorata (rimuove ombre e dominanti di colore, testo più nitido), Originale, Grigi, Bianco e nero
- **Anteprima** del documento prima di creare il PDF, con ingrandimento al tocco
- Rotazione, riordino ed eliminazione delle pagine
- **PDF** in formato A4 o adattato all'immagine, con 3 livelli di qualità
- **Condividi** il PDF (WhatsApp, email, Drive…) con il menu di condivisione del telefono, oppure salvalo
- Le pagine restano salvate sul telefono finché non le elimini; funziona anche offline

## Provarla sul PC

```
node serve.mjs
```

Poi apri http://127.0.0.1:8765

## Usarla sul telefono

La fotocamera e l'installazione richiedono HTTPS, quindi l'app va pubblicata su un hosting statico,
ad esempio GitHub Pages (Settings → Pages → Deploy from branch → `main` / root).

Poi apri l'indirizzo dal telefono e:
- **Android (Chrome)**: menu ⋮ → *Aggiungi a schermata Home* / *Installa app*
- **iPhone (Safari)**: Condividi → *Aggiungi a Home*

## Struttura

| File | Contenuto |
|---|---|
| `index.html`, `css/app.css` | Interfaccia |
| `js/app.js` | Logica dell'app, ritaglio, condivisione |
| `js/imgproc.js` | Rilevamento foglio, prospettiva, filtri |
| `js/pdf.js` | Generatore PDF (senza librerie esterne) |
| `js/db.js` | Salvataggio pagine in IndexedDB |
| `sw.js`, `manifest.webmanifest` | Funzionamento offline e installazione |

Quando modifichi l'app, aumenta `VERSION` in `sw.js` così i telefoni ricevono l'aggiornamento.
