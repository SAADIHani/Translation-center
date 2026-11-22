# Translation Center — Guide Client

*Présentation des fonctionnalités du logiciel de gestion pour bureau de traduction*

---

## 1. À quoi sert l'application ?

**Translation Center** est un logiciel de bureau conçu pour gérer toute l'activité quotidienne d'un bureau de traduction :

- réception des documents apportés par les clients,
- attribution du travail aux traducteurs,
- relecture et validation par les seniors,
- suivi des paiements (avance, solde, remboursements, dépenses),
- production de rapports d'activité.

Le logiciel fonctionne **en réseau local** : un PC du bureau joue le rôle de serveur (la base de données centrale), et tous les autres postes (réception, traducteurs, seniors, direction) s'y connectent. Tout le monde voit les mêmes informations, **en temps réel**.

---

## 2. Les 4 profils d'utilisateurs

Chaque employé reçoit un compte avec un rôle. Le rôle détermine ce qu'il voit et ce qu'il peut faire.

### Administrateur (Direction)
Accès complet. Peut :
- consulter le tableau de bord global
- créer / modifier les comptes utilisateurs
- voir tous les rapports financiers et de productivité
- gérer la caisse (paiements, dépenses, remboursements)
- configurer les paramètres du logiciel

### Réception
Le point d'entrée et de sortie du bureau. Peut :
- créer une nouvelle tâche quand un client arrive avec un document
- enregistrer l'avance payée par le client
- suivre l'avancement des tâches en cours
- encaisser le solde au moment de la remise du document fini
- imprimer/remettre les documents traduits

### Traducteur
Voit **toutes les tâches** et leurs détails. Peut :
- consulter les tâches qui lui sont attribuées
- ouvrir l'éditeur intégré pour travailler sur la traduction
- mettre en pause une traduction en cours, puis la reprendre pour pouvoir la soumettre
- soumettre la traduction terminée pour relecture
- rechercher les tâches des autres personnes dans la même liste ; ces tâches restent en lecture seule, sans accès à leurs fichiers de travail ni à leurs opérations financières

### Senior (Relecteur / Validateur)
Responsable de la qualité. Peut :
- voir la file d'attente des traductions à valider
- approuver une traduction (passe à l'étape suivante)
- retourner une traduction au traducteur avec un commentaire (correction demandée)
- consulter les rapports financiers, d’activité et de productivité
- consulter la caisse et enregistrer des dépenses
- créer des tâches avec tarification, enregistrer les paiements, gérer la remise finale et enregistrer les remboursements liés aux annulations

---

## 3. Le cycle de vie d'une tâche

Quand un client dépose un document, celui-ci suit un parcours bien défini :

```
1. Reçu                  → Réception enregistre le document et le prix total
2. Avance payée          → Le client paie une avance
3. Attribuée             → La tâche est confiée à un traducteur
4. En cours              → Le traducteur travaille
5. En relecture          → Le traducteur a soumis le travail
6. En validation         → Un senior s'en charge
7. Validée               → Le senior approuve
8. Terminée              → Le client récupère le document, paie le solde
```

Pendant l’étape **En validation**, le senior chargé de la relecture peut ajouter une **Note de validation** pour indiquer ce qu’il manque. La réception voit la note dans la liste des tâches et dans les détails, où elle peut ajouter les pièces demandées à la même tâche. La note ne change pas le statut.

À tout moment, une tâche peut aussi être :
- **Retournée** : le senior demande des corrections au traducteur
- **Annulée** : le client renonce
- **Remboursée** : remboursement total ou partiel

À l'étape « Terminée », **le logiciel demande automatiquement le paiement du solde restant** pour s'assurer qu'aucun montant n'est oublié.

---

## 4. Gestion des paiements

Chaque tâche a un **prix total** fixé dès la création (obligatoire — le logiciel ne laisse pas créer une tâche sans prix).

Le paiement peut se faire en plusieurs fois :
- **avance** à la réception du document,
- **paiements intermédiaires** si le client le souhaite,
- **solde** à la remise du document fini.

Le logiciel :
- empêche d'encaisser plus que le prix total
- bloque tout nouveau paiement quand la tâche est entièrement payée
- garde l'historique de chaque versement (date, montant, note)

---

## 5. La Caisse

Une vue dédiée à la trésorerie quotidienne, accessible à l’administration, à la réception et aux seniors :

- **Paiements reçus** des clients (toutes les tâches confondues)
- **Dépenses** du bureau (loyer, fournitures, salaires, etc.) — saisies à la main
- **Remboursements** versés aux clients
- **Solde courant** mis à jour en temps réel

Avec filtres par date pour voir « la journée », « la semaine », « le mois ». Seule l’administration peut modifier ou supprimer une dépense déjà enregistrée.

---

## 6. Les Rapports

Les rapports globaux sont accessibles à l’administration et aux seniors :

- **Vue d'ensemble** : nombre de tâches, chiffre d'affaires, encaissé, restant dû
- **Par période** : évolution dans le temps (graphique)
- **Par langue** : quelles paires de langues rapportent le plus
- **Productivité des traducteurs** : nombre de tâches, volume traduit, délais moyens
- **Productivité des seniors** : traductions personnelles et travaux des autres personnes révisés par chaque senior, comptés une seule fois par tâche

Les exports sont en français. Le **rapport individuel** est disponible en PDF pour chaque administrateur, senior ou traducteur, selon la date de soumission ou de validation. Chaque traducteur peut exporter son propre rapport. Les rapports globaux comprennent aussi les **clients avec un solde à payer** et les **livraisons prévues ou remises au transporteur**, par mois.

Pour un senior, les **traductions personnelles** et les **corrections des traductions des autres** ont des sections et des PDF séparés. Le rapport de livraison indique la création de la tâche, la date de livraison prévue ou réelle, le montant payé et le reste à payer.

Idéal pour les revues mensuelles ou la prise de décision (recrutement, tarification, etc.).

---

## 7. Multi-langue de l'interface

L'application elle-même est disponible en **trois langues** :

- Français
- Anglais
- Arabe (avec affichage de droite à gauche)

Chaque utilisateur peut choisir sa langue préférée dans son profil. Les écrans s'adaptent automatiquement.

---

## 8. Travail en temps réel

Tous les postes connectés voient les changements **immédiatement** :

- Quand la réception crée une tâche, elle apparaît instantanément dans la liste du traducteur concerné.
- Quand le traducteur soumet une traduction, elle apparaît instantanément dans la file du senior.
- Quand le senior valide, la réception le voit instantanément et peut prévenir le client.

Pas besoin de rafraîchir la page ni de relancer le logiciel.

---

## 9. Gestion des fichiers

Chaque tâche peut avoir :
- le **document original** (déposé par le client) — PDF, DOCX, image, etc.
- la **traduction** (fichier produit par le traducteur)
- un **dossier** où sont rangés les fichiers de travail

Le logiciel sait ouvrir ces fichiers directement depuis l'interface (bouton « ouvrir le dossier ») pour que les utilisateurs n'aient pas à chercher dans l'explorateur Windows.

Depuis les détails d’une tâche, la réception peut ouvrir **Documents et impression** pour imprimer la traduction ou un original depuis l’application de bureau. Si le fichier s’ouvre dans une visionneuse, utilisez **Ctrl+P** (**Cmd+P** sur Mac).

Le bouton **Imprimer** est également disponible à côté de chaque fichier dans les détails de la tâche. Les sauvegardes Word sont contrôlées par le suivi des fichiers et par une vérification périodique. Le suivi reprend après une nouvelle connexion sur le même poste ; gardez Tradexa ouvert pour envoyer les sauvegardes au serveur.

Un éditeur intégré permet aussi de travailler sur la traduction sans avoir à ouvrir Word.

---

## 10. Notifications & alertes

Le logiciel signale automatiquement :
- les tâches non validées dont la date de retrait approche dans les deux jours ou est dépassée ; le signalement s’arrête dès la validation
- les tâches qui attendent depuis trop longtemps une action
- les soldes impayés

L'administrateur peut consulter et résoudre ces alertes depuis le tableau de bord.

---

## 11. Installation & déploiement

L'application s'installe de **deux façons** au choix, sur chaque PC :

| Mode | Pour qui | Rôle du PC |
|------|----------|------------|
| **Application serveur** | Le PC central du bureau | Fait tourner le logiciel normalement avec l'interface **et** la base sur le même PC. |
| **Frontend seul** | Postes réception, traducteurs, seniors | Affiche uniquement l'interface et se connecte au PC serveur via le réseau local. |

Le PC principal du bureau utilise **Application serveur**. Les autres postes utilisent **Frontend seul**.

À la première utilisation, chaque poste en **Frontend seul** demande l'**adresse du serveur** et un **code de sécurité** (fourni une seule fois par l'administrateur). Ensuite, c'est transparent.

---

## 12. Sécurité

- Chaque utilisateur doit **se connecter avec un mot de passe**.
- Les mots de passe ne sont jamais stockés en clair (chiffrement bcrypt).
- Les sessions expirent automatiquement après une période d'inactivité.
- Le serveur n'accepte que les connexions du **réseau local** du bureau (jamais depuis Internet).
- Un **code d'installation** empêche un PC inconnu de se connecter à la base.
- Les téléchargements de fichiers sont protégés : un traducteur ne peut pas voir les fichiers d'une tâche qui ne lui est pas attribuée.

---

## 13. Activation et licence

Le logiciel utilise un système de **clé d'activation liée au PC serveur** :

- **30 jours d'essai** offerts à la première installation.
- Au-delà, une clé d'activation unique (fournie par le développeur) débloque le logiciel.
- La clé est liée à l'identifiant matériel du PC serveur — elle ne peut pas être réutilisée sur une autre machine.
- Une protection détecte les changements d'horloge système (impossible de « tricher » en reculant la date pour prolonger l'essai).
- Les postes clients n'ont **pas besoin d'activation séparée** : ils héritent de la licence du serveur.

---

## 14. Données et sauvegarde

- Toutes les données sont stockées dans une base **SQLite** sur le PC serveur, à un emplacement protégé du système (`C:\ProgramData\TranslationCenter\`).
- Les mises à jour du logiciel ne touchent jamais aux données existantes.
- **Important** : prévoir une sauvegarde régulière de ce dossier (sur disque externe ou cloud privé). Une procédure de sauvegarde automatique peut être ajoutée si vous le souhaitez.

---

## 15. Ce que le logiciel **ne fait pas** (et qu'il faut savoir)

Pour fixer les attentes :

- Il **ne traduit pas automatiquement** les documents (ce n'est pas un moteur de traduction comme Google Translate ou DeepL — c'est un outil de gestion).
- Il **ne facture pas** au sens fiscal : il enregistre les paiements mais ne génère pas de factures conformes (peut être ajouté).
- Il **ne fonctionne pas via Internet** : tout reste en local au bureau (c'est un choix de sécurité et de simplicité).
- Il **ne synchronise pas** automatiquement vers un cloud (les sauvegardes restent à organiser).

---

## 16. Évolutions possibles

Si vous souhaitez aller plus loin, voici des fonctionnalités qui peuvent être ajoutées :

- Génération automatique de **factures PDF** conformes
- **Sauvegarde automatique** quotidienne vers un dossier ou un disque externe
- **Notifications par e-mail** au client quand sa traduction est prête
- **Portail client** (le client suit ses commandes en ligne)
- **Statistiques avancées** (rentabilité par traducteur, par type de document)
- **Code-barres / QR code** sur les bordereaux pour retrouver une tâche en un scan

---

## 17. Support et maintenance

- Les **mises à jour** se font en réinstallant la nouvelle version (les données sont préservées).
- Les **logs** du serveur permettent de diagnostiquer un problème à distance.
- En cas de panne du PC serveur, la sauvegarde de `C:\ProgramData\TranslationCenter\` permet de tout restaurer sur un nouveau PC en quelques minutes.

---

*Document destiné à présenter les fonctionnalités du logiciel. Pour toute question technique ou demande d'évolution, contacter l'équipe de développement.*

## Documents, recherche et suivi mensuel

- Les traducteurs conservent dans **Tâches** la liste de leurs travaux soumis ou terminés, même après une réattribution. Le filtre **Toutes les dates** permet de retrouver les anciens travaux.
- La recherche accepte les éléments du nom complet, le numéro de tâche, les noms et types de fichiers, les téléphones, les langues et les notes. Le tri propose les dates croissantes/décroissantes et les noms de A à Z/Z à A.
- Dans **Tâches**, choisissez la date utilisée pour la période : création, attribution, dernière modification, ou attribution et modification.
- À la création, renseignez le **nombre de documents réels** : deux PDF représentant le recto et le verso d'un document comptent comme un document. Ce nombre ne dépend pas des fichiers importés.
- Dans **Rapports**, sélectionnez le mois ou une période personnalisée. Comme dans la liste des tâches, la productivité utilise la date de création, la personne actuellement assignée et le nombre actuel de documents. Seules les tâches en révision, en validation, validées ou terminées sont comptées. Le rapport senior additionne ses traductions personnelles et les travaux des autres personnes qu'il révise : par exemple, 30 + 15 + 20 = 65 documents. Chaque tâche compte une seule fois par personne, même si elle révise son propre travail. Les exports PDF et Excel utilisent les mêmes calculs.
- Les anciens travaux sans nombre connu sont signalés ; leur nombre de documents peut être renseigné dans les détails de la tâche. Les exports PDF et Excel comprennent les tableaux de productivité.
- Dans le **rapport senior**, cliquez sur le nom du senior pour développer les détails : son travail personnel apparaît en premier, puis une ligne par traducteur avec le nombre de tâches et de documents. Cliquez à nouveau pour replier les détails. Les exports présentent aussi le détail par nom.

## Téléphones, numérisation et factures

Les fiches clients et tâches proposent deux téléphones facultatifs. Les mobiles algériens conservent la validation 05/06/07 ; les numéros internationaux utilisent `+` ou `00` suivi de l'indicatif du pays.

La réception peut choisir **Scanner ou importer** après avoir sélectionné le type de document. La numérisation directe nécessite l'application Windows et un scanner compatible détecté ; les fichiers déjà numérisés peuvent être importés sur les autres plateformes.

Dans l’application de bureau, un clic droit dans un champ permet de couper, copier, coller ou tout sélectionner.

Pour les originaux d’une tâche, sélectionnez tous les fichiers à joindre. Tradexa les envoie par lots et affiche la progression. Si l’envoi s’arrête, restez sur la page et réessayez pour envoyer les fichiers restants. La limite est de 25 Mo par fichier.

Les deux formulaires de dépenses permettent de joindre des factures PDF ou images, ou de les numériser dans l'application Windows. Les justificatifs sont téléchargeables dans les détails de la dépense ; l'administrateur peut les ajouter ou les retirer lors d'une modification. Limite : 20 fichiers par envoi, 25 Mo par fichier.

## Frais de livraison et annulation d'une action

À la création, choisissez **Société de livraison** : le champ des frais apparaît sous le transporteur. Saisissez séparément les frais de traduction du bureau et les frais de livraison. Par exemple, **2 000 DA + 1 000 DA = 3 000 DA** à payer. Les détails et rapports affichent les deux montants séparément.

Dans les détails d'une tâche, **Annuler la dernière action** permet de revenir sur une attribution, un début, une pause ou une reprise du travail, une soumission, une prise en révision, une validation, un retour, une clôture, une annulation de tâche ou une opération de paiement. Chacun peut revenir sur sa propre dernière action ; l'administrateur peut revenir sur celles des autres. Il n’y a pas de limite de temps : le bouton disparaît seulement si une modification ultérieure empêche un retour sûr. Les sauvegardes de fichiers et les rappels de retrait ne bloquent pas l’annulation. Annuler une clôture supprime son paiement final automatique ; annuler une annulation de tâche retire son remboursement automatique. L’historique garde la trace du retour. La suppression définitive de tâches ou fichiers et les changements de contenu d’un fichier ne font pas partie de ce mécanisme.
