import http from "node:http";

const phone = process.argv[2];

const callback = new Promise((resolve) => {
  const receiver = http
    .createServer((req, res) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => {
        res.end("{}");
        receiver.close();
        resolve(JSON.parse(data).Body.stkCallback);
      });
    })
    .listen(9000);
});

const res = await fetch("http://127.0.0.1:8080/mpesa/stkpush/v1/processrequest", {
  method: "POST",
  headers: { authorization: "Bearer demo", "content-type": "application/json" },
  body: JSON.stringify({
    BusinessShortCode: 174379, Password: "x", Timestamp: "20260101000000",
    TransactionType: "CustomerPayBillOnline", Amount: 100, PartyA: phone, PartyB: 174379,
    PhoneNumber: phone, CallBackURL: "http://127.0.0.1:9000/cb", AccountReference: "order-1", TransactionDesc: "demo",
  }),
});
const body = await res.json();
console.log(`-> ${res.status}  ${body.ResponseDescription}`);

const cb = await callback;
console.log(`<- callback  ResultCode ${cb.ResultCode}  ${cb.ResultDesc}`);
