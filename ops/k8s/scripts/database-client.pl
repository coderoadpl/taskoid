#!/usr/bin/perl
use strict;
use warnings;
use File::Temp qw(tempfile);

# PostgreSQL's Debian image includes Perl through postgresql-common. Refuse
# unsupported connection forms rather than putting an unparsed secret in argv.
my $client = shift @ARGV // '';
die "database-client: expected psql or pg_restore\n" unless $client eq 'psql' || $client eq 'pg_restore';
my $source = $ENV{DATABASE_URL_FILE} // die "database-client: DATABASE_URL_FILE is missing\n";
open my $input, '<', $source or die "database-client: cannot read the connection file\n";
my $uri = do { local $/; <$input> };
close $input;
$uri =~ s/\r?\n\z//;
die "database-client: invalid connection URI\n" if length($uri) > 65536 || $uri =~ /[\r\n\0]/ || $uri =~ /%(?![0-9a-f]{2})/i;
my ($scheme, $authority, $path, $query) = $uri =~ m{\A(postgres(?:ql)?://)([^/?#]+)(/[^?#]+)(\?[^#]*)?\z};
die "database-client: expected a PostgreSQL URI with a host and database\n" unless defined $scheme;
sub decode_uri { my ($text) = @_; $text =~ s/%([0-9a-f]{2})/chr(hex($1))/eig; return $text; }
for my $option (split /&/, substr($query // '', 1)) {
    my ($key) = split /=/, $option, 2;
    die "database-client: credentials must use URI userinfo, not query options\n"
        if decode_uri($key) =~ /(?:password|secret|token|passfile)\z/i;
}
my $password;
if ($authority =~ /\@/) {
    my ($userinfo, $host) = $authority =~ /\A([^\@]+)\@([^\@]+)\z/;
    die "database-client: invalid URI userinfo\n" unless defined $userinfo;
    my ($user, $encoded) = split /:/, $userinfo, 2;
    die "database-client: missing database user\n" unless length $user;
    $password = decode_uri($encoded) if defined $encoded;
    $authority = "$user\@$host";
}
# Do not leave the original secret or inherited libpq credentials in the client.
delete @ENV{qw(DATABASE_URL PGPASSWORD PGDATABASE PGSERVICE PGSERVICEFILE PGPASSFILE)};
if (defined $password) {
    die "database-client: password-file mode cannot represent line breaks or NUL\n" if $password =~ /[\r\n\0]/;
    $password =~ s/([:\\])/\\$1/g;
    my ($file, $name) = tempfile('taskoid-pgpass-XXXXXX', DIR => ($ENV{TMPDIR} // '/tmp'), UNLINK => 1);
    print {$file} "*:*:*:*:$password\n" or die "database-client: cannot write password file\n";
    close $file or die "database-client: cannot close password file\n";
    $ENV{PGPASSFILE} = $name;
    # exec keeps the private file for libpq; deleting the throwaway pod removes
    # its memory-backed /tmp, including this file, on every exit path.
}
exec {$client} $client, '--dbname', "$scheme$authority$path" . ($query // ''), @ARGV;
die "database-client: cannot start the PostgreSQL client\n";
