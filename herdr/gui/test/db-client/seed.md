# Seed data for the database tests

After starting the two containers in herdr/gui/README.md ("Tests"):

```sh
PGPASSWORD='s3cret pass:word' /opt/homebrew/opt/libpq/bin/psql -X -q -h 127.0.0.1 -p 55432 -U tester -d shop <<'SQL'
create table customers (id serial primary key, name text not null, email text, vip boolean default false, created timestamptz default now());
create table orders (id serial primary key, customer_id int references customers(id), total numeric(10,2), items jsonb, note text);
create schema reporting;
create view reporting.big_orders as select * from orders where total > 100;
insert into customers (name, email, vip) values ('Ada', 'ada@example.com', true), ('Linus', null, false), ('Grace "Amazing" Hopper', 'grace@example.com', true);
insert into orders (customer_id, total, items, note) select (i % 3) + 1, (i * 37.5)::numeric, jsonb_build_array(jsonb_build_object('sku', 'S' || i, 'qty', i % 4 + 1)), case when i % 5 = 0 then null else 'note, with comma ' || i end from generate_series(1, 250) i;
SQL

mongosh "mongodb://tester:mongoTestPass1@127.0.0.1:57017/?authSource=admin&directConnection=true" --quiet --eval '
const s = db.getSiblingDB("shop");
s.orders.insertMany(Array.from({length: 120}, (_, i) => ({ number: i + 1, customer: { name: ["Ada","Linus","Grace"][i % 3], vip: i % 2 === 0 }, total: Math.round(i * 37.5 * 100) / 100, placed: new Date(Date.UTC(2026, 0, 1 + i)), tags: i % 4 === 0 ? ["gift"] : [], status: ["new","paid","sent"][i % 3] })));
s.customers.insertMany([{ name: "Ada", email: "ada@example.com" }, { name: "Linus" }]);'
```

Remove them afterwards with `docker rm -f herdr-dbtest-pg herdr-dbtest-mongo`.
