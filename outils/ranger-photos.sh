#!/bin/bash
# Mac : copie les photos et vidéos de la clé (prises par copier-photos.bat) dans Images, bien rangées.
#   Albums/<nom du dossier>/      ce qui était dans un vrai dossier (« Noël 2012 »)
#   Par date/2014/2014-07/        le reste, selon la date de la photo
#   À vérifier/                   petites images et pochettes de musique
# Les vidéos de musique (mix YouTube) restent sur la clé, avec leur liste dans « Vidéos laissées sur la clé.txt ».
# Une seule copie de chaque fichier identique. La clé ne change jamais. Se relance sans rien doubler.
# Avec --verifier : ne copie rien, relit la clé et le Mac au complet, et dit s'il manque quelque chose.
# Perl est déjà sur tous les Mac, il n'y a rien à installer.
set -u
VERIFIER=0; [ "${1:-}" = "--verifier" ] && VERIFIER=1 && shift
SOURCE="${1:-}"
DEST="${2:-$HOME/Pictures/Photos du laptop}"
if [ -z "$SOURCE" ]; then
  for d in /Volumes/*/Photos-laptop; do [ -d "$d" ] && SOURCE="$d" && break; done
fi
if [ -z "$SOURCE" ] || [ ! -d "$SOURCE" ]; then
  echo "✘ Je ne trouve pas le dossier « Photos-laptop ». Branche la clé des photos dans le Mac, puis recommence."
  echo "  Si le Mac demande d'autoriser le Terminal à lire la clé, clique sur Autoriser."
  exit 1
fi
if [ -s "$SOURCE/pas-copies.txt" ]; then
  echo "⚠ Le laptop n'a pas tout copié sur la clé (voir pas-copies.txt). Je range quand même ce qui y est."
fi
mkdir -p "$DEST" || exit 1
veille=""; command -v caffeinate >/dev/null && veille="caffeinate -i"
$veille perl - "$SOURCE" "$DEST" "$VERIFIER" <<'PERL'
use strict; use warnings;
use File::Find; use File::Path 'make_path'; use File::Copy 'copy';
use Encode qw(encode_utf8 decode_utf8); use Unicode::Normalize 'NFC';
use Digest::SHA; use POSIX 'strftime';
$| = 1;
my ($src, $dst, $verifier) = @ARGV;
my $PHOTO = qr/\.(jpe?g|jpe|jfif|png|hei[cf]|webp|gif|bmp|tiff?|psd|dng|cr[23w]|nef|arw|orf|rw2|raf|pef|srw)$/i;
my $VIDEO = qr/\.(mp4|mov|m4v|avi|mpe?g|mpe|wmv|3gp|3g2|m2?ts|mkv|flv|dv|mod|vob|asf)$/i;
my $annee = (localtime)[5] + 1900;

# Dossiers qui ne sont pas des albums : ceux de Windows, d'iCloud et des appareils photo.
my %BANAL = map { $_ => 1 } ('users', 'utilisateurs', 'documents and settings', 'public', 'pictures', 'images',
  'photos', 'photo', 'my pictures', 'mes images', 'public pictures', 'images publiques', 'saved pictures',
  'videos', 'vidéos', 'video', 'vidéo', 'my videos', 'mes vidéos', 'public videos', 'vidéos publiques', 'documents',
  'my documents', 'mes documents', 'desktop', 'bureau', 'downloads', 'téléchargements', 'uploads', 'icloud',
  'icloud photos', 'photos icloud', 'icloud pictures', 'my photo stream', 'mon flux de photos', 'shared', 'partagé',
  'dcim', 'appareil photo', 'camera', 'camera roll', 'pellicule', 'new folder', 'nouveau dossier');
sub banal {
  my $d = encode_utf8(lc NFC(decode_utf8(shift)));  # le Mac peut écrire les accents en deux morceaux
  $d =~ s/ \(\d+\)$//;
  $BANAL{$d} || $d =~ /^\d{3}[a-z_\d]{3,5}$/ || $d =~ /^[\d\s._-]+$/ }

sub album {
  my @d = split m{/}, shift; pop @d;               # sans le nom du fichier
  shift @d;                                        # lettre du disque
  splice @d, 0, 2 if @d && $d[0] =~ /^(users|utilisateurs|documents and settings)$/i;   # compte Windows
  while (@d) { my $n = pop @d; return $n unless banal($n) }
  return;
}

# Vidéos de musique téléchargées : pas copiées. Dans le doute (nom ou format d'appareil photo), on copie.
my $MUSIQUE = qr/^(megamix|dance \d+|latin|country|punk|rap|rock|music a classer\W*|musique pat)$/i;
sub mix {
  my ($rel, $nom) = @_;
  return 0 if $nom !~ $VIDEO;
  return 1 if $nom =~ /youtube|youtu\.be/i;
  return 0 if $nom =~ /^(img|mvi|vid|dsc|mov|gopr|p\d|\d{8})/i || $nom =~ /\.(mov|3gp|3g2|m2?ts|mod|dv)$/i;
  my @d = split m{/}, $rel; pop @d;
  return scalar grep { $_ =~ $MUSIQUE } @d;
}

sub bonne { my ($a, $m, $j) = @_; $a >= 1990 && $a <= $annee && $m >= 1 && $m <= 12 && $j >= 1 && $j <= 31 }
sub mois {
  my ($f, $nom, $mtime) = @_;
  if ($f =~ $PHOTO && open my $h, '<:raw', $f) {   # date écrite par l'appareil photo ; la plus vieille = la prise de vue
    read $h, my $b, 262144; close $h;
    if ((my $i = index $b, "Exif\0\0") >= 0 || $f !~ /\.(png|gif|bmp|webp)$/i) {
      $b = substr $b, $i if $i > 0;
      my @t; while ($b =~ /((?:19|20)\d\d):(\d\d):(\d\d) \d\d:\d\d:\d\d/g) { push @t, "$1-$2" if bonne($1, $2, $3) }
      return (sort @t)[0] if @t;
    }
  }
  return "$1-$2" if $nom =~ /(?<!\d)((?:19|20)\d\d)[-_.]?(\d\d)[-_.]?(\d\d)(?!\d)/ && bonne($1, $2, $3);
  my @t = localtime $mtime;
  return strftime('%Y-%m', @t) if bonne($t[5] + 1900, $t[4] + 1, $t[3]);
  return;
}
sub empreinte { my $s = eval { Digest::SHA->new(256)->addfile($_[0], 'b')->hexdigest }; $s }
sub go { sprintf('%.1f Go', $_[0] / 1e9) =~ s/\./,/r }

print "Je regarde ce qu'il y a sur la clé…\n";
my (@f, @mix, $total, $illisible); $total = 0; my $tmix = 0; $illisible = 0;
local $SIG{__WARN__} = sub { $illisible++; print "  ⚠ $_[0]" };   # un dossier que le Mac n'arrive pas à lire
find({ no_chdir => 1, wanted => sub {
  my ($nom) = m{([^/]+)$};
  return if $nom =~ /^\._/ || -l $_ || !-f _ || ($nom !~ $PHOTO && $nom !~ $VIDEO);
  my ($t, $m) = (stat _)[7, 9]; my $rel = substr $_, 1 + length $src;
  if (mix($rel, $nom)) { push @mix, $rel; $tmix += $t; return }
  my $alb = album($rel); my $coin;
  $coin = 'À vérifier' if $nom =~ /^(folder|cover|front|back|albumart.*)\.\w+$/i || ($nom =~ $PHOTO && $t < 50000);
  push @f, { de => $_, nom => $nom, t => $t, m => $m, alb => $alb, coin => $coin,
             ordre => $coin ? 2 : defined $alb ? 0 : 1 };
  $total += $t;
} }, $src);
delete $SIG{__WARN__};
die "✘ Le Mac n'arrive pas à lire toute la clé. Rien n'a été copié. Débranche-la, rebranche-la, puis recommence.\n" if $illisible;
my $note = "$dst/Vidéos laissées sur la clé.txt";
if (@mix) {
  open my $h, '>', $note or die "✘ Je ne peux pas écrire dans $dst : $!\n";
  print $h "$_\n" for sort @mix; close $h or die "✘ $note : $!\n";
  printf "%d vidéos de musique (mix YouTube) laissées sur la clé, %s.\n", scalar @mix, go($tmix);
} else { unlink $note }
die "✘ Aucune photo ni vidéo à ranger dans $src\n" unless @f;

if ($verifier) {
  my (%mac, @manque, @mac); my $n = 0;
  find({ no_chdir => 1, wanted => sub { push @mac, $_ if !-l $_ && -f _ && ($_ =~ $PHOTO || $_ =~ $VIDEO) && !m{/\._[^/]*$} } }, $dst);
  print "Je relis les ", scalar @mac, " fichiers du Mac…\n";
  for (@mac) { $n++; print "  $n / ", scalar @mac, "\r" if $n % 20 == 0; my $s = empreinte($_); $mac{$s} = 1 if $s }
  print "\nJe les compare avec les ", scalar @f, " fichiers de la clé…\n"; $n = 0;
  for my $f (@f) { $n++; print "  $n / ", scalar @f, "\r" if $n % 20 == 0;
    my $s = empreinte($f->{de}); push @manque, $f->{de} unless $s && $mac{$s} }
  print "\n";
  if (@manque) {
    print "✘ N'EFFACE PAS LA CLÉ : ", scalar @manque, " fichiers manquent sur le Mac ou sont illisibles :\n";
    print "    $_\n" for @manque[0 .. ($#manque < 19 ? $#manque : 19)];
    exit 1;
  }
  print "✔ Vérifié : les ", scalar @f, " photos et vidéos de la clé sont toutes sur le Mac, identiques.\n";
  print "  Pas copiées exprès : ", scalar @mix, " vidéos de musique (Vidéos laissées sur la clé.txt).\n" if @mix;
  exit 0;
}

# Ce qui est déjà rangé (si on relance).
my $liste = "$dst/.deja-ranges"; my %vu; my $deja = 0;
if (open my $h, '<', $liste) {
  while (<$h>) { chomp; my ($s, $t, $p) = split /\t/, $_, 3;
    next unless defined $p && -f "$dst/$p" && -s _ == $t; $deja += $t unless $vu{$s}; $vu{$s} = $p }
}
open my $p, '-|', 'df', '-Pk', $dst or die "✘ df : $!\n";
my ($libre) = (<$p>)[-1] =~ /\s\d+\s+\d+\s+(\d+)\s+\d+%/ or die "✘ Je ne peux pas lire la place libre du Mac.\n";
$libre *= 1024;
printf "%d fichiers, %s. Place libre sur le Mac : %s.\n", scalar @f, go($total), go($libre);
if ($total - $deja + 5e9 > $libre) {
  die "✘ Pas assez de place sur le Mac (je garde 5 Go libres). Rien n'a été copié.\n";
}

open my $L, '>>', $liste or die "✘ Je ne peux pas écrire dans $dst : $!\n";
{ my $x = select $L; $| = 1; select $x }
my ($n, $neuf, $double, $encore) = (0, 0, 0, 0); my @rate;
for my $f (sort { $a->{ordre} <=> $b->{ordre} || $a->{de} cmp $b->{de} } @f) {
  $n++; print "  $n / ", scalar @f, "\r" if $n % 20 == 0;
  my $s = empreinte($f->{de});
  if (!$s) { push @rate, $f->{de}; next }
  if ($vu{$s}) { $double++; next }
  my $mois = $f->{coin} || defined $f->{alb} ? undef : mois($f->{de}, $f->{nom}, $f->{m});
  my $d = $f->{coin} ? $f->{coin} : defined $f->{alb} ? "Albums/$f->{alb}"
        : $mois ? 'Par date/' . substr($mois, 0, 4) . "/$mois" : 'Par date/Sans date';
  my ($base, $ext) = $f->{nom} =~ /^(.*)(\.[^.]+)$/;
  my $p = "$d/$f->{nom}"; my $i = 2;
  $p = "$d/$base (" . $i++ . ")$ext" while -e "$dst/$p";
  make_path("$dst/$d", { error => \my $err });
  my $tmp = "$dst/.copie-en-cours";
  # La copie est relue avant de compter.
  if (copy($f->{de}, $tmp) && (empreinte($tmp) // '') eq $s && utime($f->{m}, $f->{m}, $tmp) && rename $tmp, "$dst/$p") {
    print $L "$s\t$f->{t}\t$p\n"; $vu{$s} = $p; $neuf++;
  } else { unlink $tmp; push @rate, $f->{de} }
}
print "\n";
print "  $neuf fichiers rangés\n  $double déjà là ou en double (une seule copie gardée)\n";
if (@rate) {
  print "✘ ", scalar @rate, " fichiers n'ont pas pu être copiés :\n"; print "    $_\n" for @rate[0 .. ($#rate < 19 ? $#rate : 19)];
  print "  N'efface pas la clé ni le laptop. Recommence la commande, puis envoie-moi ce qui s'affiche.\n"; exit 1;
}
print "✔ Fini : ", @mix ? "tout, sauf les vidéos de musique," : 'tout ce qui est sur la clé', " est sur le Mac, vérifié, dans :\n  $dst\n  La clé n'a pas changé.\n";
print "  ", scalar @mix, " vidéos de musique sont restées sur la clé. Leur liste : Vidéos laissées sur la clé.txt\n  Regarde-la avant d'effacer la clé.\n" if @mix;
PERL
code=$?
[ $code -eq 0 ] && [ $VERIFIER -eq 0 ] && command -v open >/dev/null && open "$DEST"
exit $code
