# La caméra de la porte

Une caméra USB branchée dans la Z200 vise la porte. Elle allume la lumière quand quelqu'un passe, aux heures que tu choisis, et le panneau te dit si la porte est ouverte ou fermée.

> Les images restent dans la mémoire de la tour : elles ne sont jamais enregistrées ni envoyées sur Internet. Le micro de la caméra n'est pas utilisé. Comme le reste du panneau, la page est visible par les appareils sur ton Wi-Fi.

## 1. Donner la permission (une seule fois)

Sur le Mac, dans **Terminal** :

```
ssh -t alexy@192.168.2.99 'sudo usermod -aG video alexy'
```

Ensuite, sur l'iPad : **Réglages › Mettre à jour**. Si le panneau est déjà à jour, redémarre-le avec `ssh -t alexy@192.168.2.99 'sudo systemctl restart panneau'`. La copie et la conversion des DVD continuent.

## 2. Montrer la porte (une seule fois)

Place d'abord la caméra pour de bon, puis ouvre **Maison › Porte** :

1. Touche **Changer le cadre de la porte**, glisse ton doigt d'un coin à l'autre de la porte, puis **Garder ce cadre**.
2. Ferme la porte, éloigne-toi, puis touche **Elle est fermée**.
3. Ouvre la porte, éloigne-toi, puis touche **Elle est ouverte**.

Si elle se trompe plus tard (le soir, par exemple), touche le bon bouton : elle retient ce nouvel exemple. Si la caméra bouge, refais les 3 étapes.

## 3. Allumer la lumière

Active **Allumer la lumière**, puis choisis la lumière et les heures. La même heure deux fois veut dire toute la journée.

- Elle éteint seulement une lumière qu'elle a allumée elle-même.
- Si tu éteins la lumière à la main, elle attend 5 minutes avant de recommencer.

## Bon à savoir

- Dans le noir complet, une caméra ordinaire ne voit rien : garde une petite lumière près de la porte.
- Ce n'est pas un système d'alarme : elle peut se tromper ou manquer un passage.
