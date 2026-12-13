export default {
'api/routes.py':`from fastapi import FastAPI
from services.transactions import process_transaction

app = FastAPI()

@app.post("/transactions")
def create_transaction(payload: dict):
    customer = payload["customer_id"]
    cents = int(payload["amount_cents"])
    return process_transaction(customer, cents)`,
'services/transactions.py':`from services.risk import assess_risk
from services.payments import charge
from storage.ledger import save_transaction

def process_transaction(customer, cents):
    if cents <= 0:
        return {"error": "Invalid amount"}
    risk = assess_risk(customer, cents)
    if risk == "high":
        return {"status": "review"}
    receipt = charge(customer, cents)
    if not receipt["approved"]:
        return {"status": "declined"}
    save_transaction(customer, cents, receipt["id"])
    return {"status": "paid", "id": receipt["id"]}`,
'services/risk.py':`import sqlite3

def daily_total(customer):
    with sqlite3.connect("ledger.db") as db:
        row = db.execute(
            "SELECT SUM(cents) FROM payments "
            "WHERE customer=? AND date(created)=date('now')",
            (customer,)
        ).fetchone()
        return row[0] or 0

def assess_risk(customer, cents):
    projected = daily_total(customer) + cents
    if projected > 500000:
        return "high"
    return "low"`,
'services/payments.py':`import requests

def charge(customer, cents):
    payload = {"customer": customer, "amount": cents}
    response = requests.post(
        "https://api.stripe.com/v1/charges",
        data=payload, timeout=5
    )
    response.raise_for_status()
    data = response.json()
    return {"id": data["id"], "approved": data["paid"]}`,
'storage/ledger.py':`import sqlite3

def save_transaction(customer, cents, ref):
    with sqlite3.connect("ledger.db") as db:
        db.execute(
            "INSERT INTO payments(customer,cents,ref) VALUES(?,?,?)",
            (customer, cents, ref)
        )`
}
