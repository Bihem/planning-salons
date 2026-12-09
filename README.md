# Planning salons

Logiciel de planning pour une entreprise de coiffure à plusieurs salons : planning de la semaine et du mois, congés, absences, retards, pointage des apprentis, notes et assistant vocal.

Site : https://dikengadesign.fr/planning-salons/

## Fonctions

- **Connexion** : gérant, salariés, apprentis. Les codes à 4 chiffres sont désactivés pour le moment (mettre `NO_PIN` à `false` dans index.html pour les réactiver).
- **Planning** semaine et mois, plusieurs salons, horaires en un clic, glisser-déposer au doigt ou à la souris (vers un autre jour ou une autre personne, échange automatique), copie de la semaine passée, publication avec notifications.
- **Tous les salariés voient le planning de toute l'équipe** (lecture seule, horaires publiés uniquement).
- **Congés, absences, retards** : demandes, validation, remplacements proposés automatiquement.
- **Pointage** (apprentis, ou toute personne pour qui il est activé) : arrivée et départ, retard détecté automatiquement, correction par le gérant.
- **Règles horaires** : 10 h/jour, 11 h de repos, 48 h/semaine ; apprentis mineurs : 8 h/jour, 35 h/semaine, 12 h de repos.
- **Sur téléphone, le même planning que sur ordinateur** : toute l'équipe sur la semaine, défilement de côté, première colonne fixe.
- **Un planning par salon**, chacun avec ses dates, alignés quand on fait défiler.
- **Renforts** : glisser l'horaire d'un salarié vers la ligne « Renfort » d'un autre salon l'y envoie ce jour-là ; il apparaît dans ce salon avec la mention « Renfort ». Pour le faire revenir, glisser l'horaire sur sa ligne dans son salon.
- **Annulation fiable** : toute modification peut être annulée, sur plusieurs niveaux, avec « Refaire » (Ctrl/Cmd+Z, Ctrl/Cmd+Maj+Z sur ordinateur). Un déplacement n'est jamais bloqué ; les points à vérifier sont signalés.
- **Historique des modifications** : chaque action, avec l'heure et qui l'a faite.
- **Heures de la semaine** : prévu comparé au contrat, par salarié et par salon.
- **État de publication par salon** (« Publié » ou « N non publiés ») et **effectif manquant** indiqué sous chaque jour.
- **Échanges d'horaires** : un salarié propose d'échanger un horaire avec un collègue ; le collègue et le gérant sont prévenus ; le planning ne change qu'après validation du gérant.
- **Pointage détaillé** : prévu, arrivée, départ, retard ; correction par le gérant avec motif obligatoire et historique des corrections.
- **Glisser au doigt** : appui long d'une demi-seconde sur un horaire, puis glisser vers un autre jour ou une autre personne (la page défile toute seule au bord de l'écran).
- **Notes** sur chaque horaire, écrites ou dictées, affichées en clair dans le planning, et **note du jour** par salon (ligne jaune en haut du planning), visible par toute l'équipe.
- **Assistant vocal** en français (reconnaissance et synthèse vocale du navigateur) : créer un horaire, déclarer une absence ou un retard, pointer, ajouter une note, demander qui travaille, compter les heures, lire les notifications. Chaque modification est confirmée avant d'être enregistrée.
- **Annuler** après chaque action, transitions fluides (View Transitions), application installable sur téléphone et utilisable hors connexion (PWA).

## Synchronisation

Toutes les modifications s'affichent instantanément dans tous les onglets et fenêtres ouverts sur le même appareil (BroadcastChannel). Les données sont enregistrées dans le navigateur.

Pour synchroniser entre plusieurs téléphones et ordinateurs (gérant et salariés sur leurs propres appareils), il faut ajouter un serveur : toutes les écritures passent déjà par une seule fonction `save()`, qu'il suffit de brancher sur une base temps réel (Cloudflare Durable Objects, Supabase Realtime…).
