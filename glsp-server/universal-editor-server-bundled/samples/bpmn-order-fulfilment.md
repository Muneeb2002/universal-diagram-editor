# BPMN order fulfilment

Use **Import ZIP** to open `bpmn-order-fulfilment.zip`. The ZIP includes the existing BPMN Ecore packages, a graphical model, shape mappings, and a populated collaboration diagram. The graphical model, mappings, and instance diagram are also available separately under `visual-configurations`, `mappings`, and `instances`.

The customer pool is a black box. The store pool shows two lanes for the order desk and fulfilment. Five named message flows cross the pool boundary. Each flow references a `Message` in the model. The order message starts the store process. An exclusive event-based gateway then waits for either an acceptance message or a timer after the store sends the quote.

The five message flows use separate connection points along the bottom of the customer pool. Tasks, events, and gateways also have connection points. The diagram stores label positions for task names, event and gateway captions, and the named flows. The pool names are rotated in their name bands.

To try creating a sequence flow, set **Order desk** as the container, choose **SequenceFlow**, then select a source and target such as **StartEvent (OrderReceived)** and **SendTask (QuoteOrder)**.

| Gateway | Role in the example |
|---|---|
| Exclusive | Route a valid order to quoting or take the default rejection path. |
| Event-based | Wait for the quote to be accepted or expire. |
| Parallel | Start stock, payment, and address checks together. |
| Complex | Continue once any two of the three checks finish. |
| Inclusive | Take gift wrapping, insurance, both, or the default path, then join the selected branches. |

The example is a non-executable process. Conditions, the two-of-three rule, and the 48-hour duration are recorded as expression descriptions. The graphical profile uses the message marker for start events and the timer marker for intermediate catch events, matching the event definitions used in this example.

The layout takes inspiration from the collaboration examples in [bpmn.io](https://bpmn.io/toolkit/bpmn-js/examples/). Gateway markers and flow notation follow the [OMG BPMN 2.0.2 specification](https://www.omg.org/spec/BPMN/2.0.2/About-BPMN/).
